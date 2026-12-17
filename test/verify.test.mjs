import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { writeFile, mkdtemp, mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { writePsdBuffer } from 'ag-psd'
import { compareFrames } from '../core/verify.mjs'
import { parse, toolsFor } from '../core/contracts.mjs'
import { createReader } from '../core/reader.mjs'
import { studyReader } from '../adapters/study.mjs'
import { encode } from '../apps/mcp/server.mjs'
const box = (left, top, right = left + 1, bottom = top + 1) => ({ left, top, right, bottom })
const whole = box(0, 0, 5, 2)
const plane = (bounds, ...rgba) => ({ ...bounds, data: Uint8Array.from(rgba) })
const frame = () => ({
  width: 5,
  height: 2,
  paths: ['old path'],
  composite: plane(whole, ...new Array(40).fill(255)),
  layers: [{ signature: 'paper', pixels: plane(whole, ...new Array(40).fill(255)) }],
})
const regions = [box(0, 1), box(4, 1)]
const args = { addedLayers: 1, addedPaths: 0, regions }
function edit() {
  const before = frame(),
    after = frame()
  const pixels = plane(box(0, 1, 5, 2), ...new Array(20).fill(0))
  for (const i of [0, 16]) {
    pixels.data.set([225, 47, 49, 255], i)
    after.composite.data.set([225, 47, 49, 255], 20 + i)
  }
  after.layers.push({ signature: 'new', pixels })
  return { before, after, pixels }
}
test('new ink is measured in document coordinates, with gaps protected and coordinates deduplicated', () => {
  const { before, after, pixels } = edit()
  const check = () => compareFrames(before, after, args).report
  const ok = check()
  assert.equal(ok.verdict, 'PASS')
  assert.deepEqual(ok.actual, { bounds: box(0, 1, 5, 2), count: 2 })
  pixels.data.set([255, 255, 255, 1], 8)
  const leak = check()
  assert.equal(leak.verdict, 'FAIL')
  assert.deepEqual(leak.outside, { bounds: box(2, 1), count: 1 })
  assert.deepEqual(leak.reasons, ['OUT_OF_BOUNDS'])
  assert.equal(leak.composite.count, 2)
  assert.equal(leak.raw.count, 3)
})
test('missing effects, empty layers, no change and explicitly unchanged have separate outcomes', () => {
  const { before, after, pixels } = edit()
  after.composite.data.set(before.composite.data)
  assert.deepEqual(compareFrames(before, after, args).report.reasons, ['MISSING_EFFECT'])
  assert.equal(compareFrames(before, after, { ...args, expect: 'pixels' }).report.verdict, 'PASS')
  pixels.data.fill(0)
  assert.deepEqual(compareFrames(before, after, args).report.reasons, ['EMPTY_LAYER', 'NO_CHANGE'])
  assert.equal(
    compareFrames(before, before, { addedLayers: 0, addedPaths: 0, regions: [], expect: 'unchanged' }).report
      .verdict,
    'PASS'
  )
})
test('same-looking changes to paths, layer metadata and hidden RGB on existing layers are flagged', () => {
  const { before, after } = edit()
  before.layers[0].pixels.data[23] = after.layers[0].pixels.data[23] = 0
  after.layers[0].pixels.data[20]--
  after.layers[0].signature = 'different'
  after.paths[0] = 'different path'
  const { report, image } = compareFrames(before, after, {
    ...args,
    evidence: { plane: 'layer', index: 0, bounds: regions[0] },
  })
  assert.equal(report.verdict, 'FAIL')
  assert.deepEqual(report.reasons, ['PROTECTED_PATH', 'STRUCTURE', 'PROTECTED_LAYER'])
  assert.deepEqual([...image.bytes], [0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255])
})
test('mask pixels use gray, exact offsets and outside value independently of composite alpha', () => {
  const before = frame()
  before.layers[0].mask = { ...plane(box(4, 1), 15, 15, 15, 255), outside: 255 }
  const after = structuredClone(before)
  after.layers[0].mask.data[0] = 16
  const options = { regions: [box(4, 1)], expect: 'pixels', addedLayers: 0, addedPaths: 0 }
  assert.deepEqual(compareFrames(before, after, options).report.reasons, ['PROTECTED_MASK', 'MISSING_EFFECT'])
  const { image, report } = compareFrames(before, after, {
    ...options,
    maskIndex: 0,
    evidence: { plane: 'mask', index: 0, bounds: box(3, 1, 5, 2) },
  })
  assert.equal(report.verdict, 'PASS')
  assert.equal(report.masks.count, 1)
  assert.equal(report.raw.count, 0)
  assert.deepEqual(
    [image.bytes[0], image.bytes[4], image.bytes[12], image.bytes[16], image.bytes[20]],
    [255, 15, 16, 0, 255]
  )
  after.layers[0].mask.outside = 0
  assert.equal(compareFrames(before, after, { ...options, maskIndex: 0 }).report.outside.count, 9)
  assert.equal(compareFrames(frame(), frame(), { ...options, maskIndex: 0 }).report.verdict, 'INCONCLUSIVE')
})
test('verifier rejects paths, malformed ranges and ambiguous plane/index bindings', () => {
  const input = {
    ...args,
    projectId: 'project',
    sessionId: randomUUID(),
    workKey: randomUUID(),
    before: randomUUID(),
    after: randomUUID(),
  }
  assert.deepEqual(parse('ps_verify', input), input)
  for (const patch of [
    { path: 'file.psd' },
    { before: '../' },
    { after: input.before },
    { regions: [] },
    { regions: [box(1536, 0)] },
    { regions: [box(2, 2, 2, 2)] },
    { regions: Array(9).fill(whole) },
    { addedPaths: 2 },
    { expect: 'unchanged' },
    { maskIndex: 0 },
    { evidence: { plane: 'composite', index: 0, bounds: whole } },
    { evidence: { plane: 'layer', bounds: whole } },
  ]) {
    assert.throws(() => parse('ps_verify', { ...input, ...patch }), { code: 'INVALID_ARGUMENT' })
  }
})
test('metadata and region policies reject unauthorized crops before any PSD is read', async () => {
  let calls = 0
  const host = {
    backend: 'panel',
    projectId: 'project',
    document: assert.fail,
    paint: assert.fail,
    status: async () => ({ available: false }),
    comparison: async () => {
      calls++
      return edit()
    },
  }
  const plain = createReader({ host })
  const {
    data: { projectId, sessionId },
  } = await plain('ps_capabilities', {})
  const input = {
    projectId,
    sessionId,
    workKey: randomUUID(),
    before: randomUUID(),
    after: randomUUID(),
    ...args,
  }
  const evidence = { plane: 'composite', bounds: whole }
  assert.equal((await plain('ps_verify', { ...input, evidence })).data.code, 'PIXELS_DISABLED')
  const read = createReader({ host, pixels: 'region', encode })
  input.sessionId = (await read('ps_capabilities', {})).data.sessionId
  assert.equal(
    (await read('ps_verify', { ...input, evidence: { ...evidence, bounds: box(0, 0, 512, 512) } })).data.code,
    'REGION_REQUIRED'
  )
  assert.equal((await read('ps_verify', { ...input, regions: [box(1024, 1)] })).data.code, 'INVALID_ARGUMENT')
  assert.equal((await read('ps_verify', { ...input, sessionId })).data.code, 'STALE_BINDING')
  assert.equal(calls, 0)
  const r = await read('ps_verify', { ...input, evidence })
  assert.equal(r.data.verdict, 'PASS')
  assert.deepEqual(r.data.evidence.panels, ['before', 'after', 'changed'])
  const png = PNG.sync.read(r.image)
  assert.deepEqual([png.width, png.height], [15, 2])
  assert.equal(png.data.readUInt32BE((15 + 10) * 4), 0xffffffff)
  assert.equal(png.data.readUInt32BE((15 + 12) * 4), 255)
  assert.equal(JSON.stringify(r.data).includes('signature'), false)
})
test('read-only study pins both audited PSD digests and IDs for the lifetime of the reader', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ps-study-'))
  const ids = ['t21-' + randomUUID(), 't21-' + randomUUID()]
  const imageData = { width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4).fill(255) }
  const bytes = writePsdBuffer({
    width: 256,
    height: 256,
    children: [1, 2, 3, 4].map((i) => ({ name: 'private-' + i, imageData })),
    imageData,
  })
  for (const id of ids) {
    const path = join(root, id)
    await mkdir(path)
    await writeFile(join(path, 'study.psd'), bytes)
    await writeFile(
      join(path, 'audit.json'),
      JSON.stringify({
        width: 256,
        height: 256,
        layerCount: 4,
        psdSha256: createHash('sha256').update(bytes).digest('hex'),
      })
    )
    await writeFile(
      join(path, 'report.json'),
      JSON.stringify({ status: 'passed', host: '25.9.0', reopened: true, originalUnchanged: true })
    )
  }
  await assert.rejects(studyReader('../', ids[1], root))
  const host = await studyReader(...ids, root)
  assert.deepEqual(
    toolsFor(host).map((t) => t.name),
    ['ps_capabilities', 'ps_verify']
  )
  const run = createReader({ host })
  const { data: caps } = await run('ps_capabilities', {})
  const { workKey, before, after } = caps.verification.pair
  const input = {
    projectId: caps.projectId,
    sessionId: caps.sessionId,
    workKey,
    before,
    after,
    addedLayers: 0,
    addedPaths: 0,
    regions: [],
    expect: 'unchanged',
  }
  const r = await run('ps_verify', input)
  assert.equal(r.data.verdict, 'PASS')
  assert.ok(!JSON.stringify(r.data).includes('private-'))
  assert.equal((await run('ps_verify', { ...input, after: randomUUID() })).data.code, 'STALE_BINDING')
  await writeFile(join(root, ids[1], 'study.psd'), 'replaced')
  assert.equal((await run('ps_verify', input)).data.verdict, 'INCONCLUSIVE')
})
