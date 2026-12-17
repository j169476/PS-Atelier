import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writePsdBuffer } from 'ag-psd'
import nacl from 'tweetnacl'
import { encode } from '../apps/mcp/server.mjs'
import { proofCodec } from '../adapters/retouch-proof.mjs'
import { checkRevision, documentPSD, fingerprint } from '../adapters/retouch-psd.mjs'
import { retouchProtocol, retouchLedger } from '../adapters/retouch.mjs'
import { tipComponent, retouchLayer } from '../core/drawing/retouch.mjs'
import { comparePlate } from '../scripts/review-retouch.mjs'
import { PNG } from 'pngjs'

const box = (left, top, right, bottom) => ({ left, top, right, bottom })
const shape = box(0, 0, 16, 16)
const pixel = (x, y) => 4 * (y * 16 + x)
const layer = (id) => ({
  id,
  name: 'L' + id,
  ...shape,
  imageData: { width: 16, height: 16, data: new Uint8ClampedArray(1024) },
})
const light = (id) => ({ id, name: 'L' + id, group: 5, region: shape, kind: 'light', tint: [255, 167, 63] })
const tip = { ...light(3), group: 6, kind: 'tip', seed: [6, 5], shift: [1, 2], protect: box(11, 2, 14, 14) }
function hair() {
  const l = layer(3)
  for (let i = 1; i < 15; i++) for (const x of [6, 12]) l.imageData.data.set([200, 90, 112, 252], pixel(x, i))
  return l
}
test('warm light preserves hidden RGB, coverage and faint halo without modifying the source', () => {
  const l = layer(1),
    raw = l.imageData.data
  raw.set([19, 87, 36, 0, 255, 255, 255, 1, 192, 240, 227, 255])
  const copy = raw.slice(),
    out = retouchLayer(l, light(1))
  assert.deepEqual([...out.slice(0, 12)], [19, 87, 36, 0, 255, 167, 63, 1, 240, 157, 59, 255])
  assert.deepEqual(raw, copy)
  assert.throws(() => retouchLayer(layer(1), light(1)))
})
test('tip sampling excludes a separate nearby wisp, including its transparent edges', () => {
  const l = hair(),
    a = l.imageData.data
  const b = retouchLayer(l, tip)
  assert.notDeepEqual([...a], [...b])
  for (let y = 0; y < 16; y++) {
    const start = pixel(10, y)
    assert.deepEqual([...b.slice(start, start + 24)], [...a.slice(start, start + 24)])
  }
  const mask = tipComponent(l, tip)
  assert.equal(mask[pixel(6, 6) / 4], 1)
  assert.equal(mask[pixel(12, 6) / 4], 0)
  // A bridge outside the working window does not make the strands one object.
  for (let x = 6; x <= 12; x++) a[pixel(x, 14) + 3] = 128
  assert.throws(() => retouchLayer(l, tip))
  assert.equal(tipComponent(l, { ...tip, region: box(0, 0, 16, 14) })[pixel(12, 6) / 4], 0)
})
test('ambiguous seed, empty protection, invalid bounds or extreme displacement fail closed', () => {
  for (const patch of [
    { seed: [2, 2] },
    { seed: [12, 2] },
    { protect: box(1, 1, 2, 2) },
    { protect: box(8, 2, 16, 18) },
    { region: box(1, 1, 25, 16) },
    { shift: [7, 1] },
    { shift: [0, 0] },
  ])
    assert.throws(() => retouchLayer(hair(), { ...tip, ...patch }))
})
function example() {
  const layers = [layer(1), layer(2)]
  const background = layer(8)
  background.imageData.data.fill(255)
  const doc = {
    width: 16,
    height: 16,
    imageResources: { savedPaths: [{ name: 'curve' }] },
    children: [background, { id: 5, children: layers }, { id: 6, children: [hair()] }],
    imageData: structuredClone(background.imageData),
  }
  for (const [i, l] of layers.entries()) {
    l.imageData.data.set([255, 255, 255, 170], pixel(i + 1, 1))
    l.imageData.data.set([250, 230, 214, 24], pixel(7, 7))
  }
  const after = structuredClone(doc)
  for (const l of after.children[1].children) {
    l.imageData.data.set(retouchLayer(l, light(l.id)))
    after.imageData.data[pixel(l.id, 1) + 1] = 123
  }
  after.imageData.data[pixel(7, 7) + 1] = 210
  return { doc, after, targets: [light(1), light(2)] }
}
test('two overlapping glows need independent evidence and a lossless comparison plate', () => {
  const { doc, after, targets } = example()
  const report = checkRevision(doc, after, targets)
  assert.deepEqual(
    report.targets.map((t) => t.visible),
    [1, 1]
  )
  assert.equal(report.composite, 3)
  assert.equal(report.protectedLayers, 2)
  const plate = comparePlate(doc.imageData, after.imageData, report)
  assert.equal(PNG.sync.read(plate.image).width, 7)
  assert.equal(plate.peak, 132)
  after.imageData.data[pixel(2, 1) + 1] = 255
  assert.throws(() => checkRevision(doc, after, targets))
})
test('the complete PSD proof rejects a hidden RGB edit, path, group or composite drift', () => {
  for (const tamper of [
    (d) => d.children[2].children[0].imageData.data[0]++,
    (d) => d.children[1].children[0].imageData.data[pixel(1, 1) + 3]++,
    (d) => d.children[1].children.reverse(),
    (d) => (d.children[1].hidden = true),
    (d) => (d.imageResources.savedPaths[0].name = 'other'),
    (d) => d.imageData.data[pixel(2, 2)]--,
    (d) => d.imageData.data[pixel(15, 15)]--,
  ]) {
    const { doc, after, targets } = example()
    tamper(after)
    assert.throws(() => checkRevision(doc, after, targets))
  }
  const { doc, after, targets } = example()
  const report = checkRevision(doc, after, targets)
  after.imageData.data[pixel(0, 0)]--
  assert.throws(() => comparePlate(doc.imageData, after.imageData, report))
  assert.throws(() => documentPSD(Buffer.alloc(240)))
})
test('paired storage authenticates each receipt and rejects edits, wrong peers and cross-project reuse', () => {
  const server = nacl.box.keyPair(),
    panel = nacl.box.keyPair()
  const write = proofCodec(nacl, panel.secretKey, server.publicKey, 'one')
  const read = proofCodec(nacl, server.secretKey, panel.publicKey, 'one')
  const payload = { stage: 1, requestId: randomUUID(), before: 'abc', after: 'def' }
  const a = write.seal(payload)
  assert.deepEqual(read.open(a), payload)
  assert.notDeepEqual(write.seal(payload), a)
  assert.throws(() => proofCodec(nacl, server.secretKey, panel.publicKey, 'two').open(a))
  assert.throws(() => proofCodec(nacl, nacl.box.keyPair().secretKey, panel.publicKey, 'one').open(a))
  a[33] ^= 1
  assert.throws(() => read.open(a))
  assert.throws(() => read.open(new Uint8Array()))
})
function setup(pixels = 'region') {
  const projectId = 'bridge-' + randomUUID(),
    sessionId = randomUUID()
  const binding = { projectId, sessionId }
  const job = { requestId: randomUUID(), action: 'warm-lights' }
  const revision = 'a'.repeat(128),
    doc = example().doc
  const plan = { ...binding, ...job, expectedRevision: revision }
  const state = { versions: [{ revision, doc }], frozen: false }
  let writes = 0,
    reserved = 0
  const bridge = {
    sessionId,
    status: async () => ({ available: true, version: '25.9.0' }),
    retouch: async (record) => {
      writes++
      assert.equal(record.before, revision)
      assert.equal(record.requestId, job.requestId)
      throw Error('lost reply')
    },
  }
  const ledger = {
    load: async () => state,
    reserve: async () => {
      reserved++
      return { ...job, before: revision }
    },
  }
  const options = { id: projectId, pixels, store: { program: { targets: [light(1), light(2), tip] } } }
  const api = retouchProtocol(options, bridge, encode, ledger)
  const call = async (name, input = {}, signal) => (await api.call('ps_' + name, input, signal)).data
  return { api, state, plan, job, call, binding, revision, bridge, count: () => [reserved, writes] }
}
test('invalid input, stale plan, stale binding and cancelled requests never reserve a write', async () => {
  const { call, binding, job, plan, bridge, count } = setup()
  assert.equal((await call('plan', { ...plan, file: 'x' })).code, 'INVALID_ARGUMENT')
  assert.equal((await call('plan', { ...plan, action: 'bend-tip' })).code, 'STALE_REVISION')
  const { planId } = await call('plan', plan)
  const apply = { ...binding, ...job, planId }
  assert.equal((await call('apply', { ...apply, requestId: randomUUID() })).code, 'PLAN_EXPIRED')
  assert.equal((await call('apply', apply, AbortSignal.abort())).code, 'CANCELLED')
  assert.equal((await call('apply', apply)).code, 'PLAN_EXPIRED')
  bridge.sessionId = randomUUID()
  assert.equal((await call('plan', plan)).code, 'STALE_BINDING')
  assert.deepEqual(count(), [0, 0])
})
test('a missing receipt freezes the operation and a new session reconciles it without replay', async () => {
  const { call, state, binding, job, plan, bridge, count, revision } = setup()
  const { planId } = await call('plan', plan)
  const apply = { ...binding, ...job, planId }
  assert.equal((await call('apply', apply)).code, 'UNKNOWN')
  state.frozen = true
  state.pending = job
  assert.equal((await call('capabilities')).writeEnabled, false)
  assert.equal((await call('plan', plan)).code, 'UNKNOWN')
  assert.equal((await call('job', { ...binding, ...job })).code, 'UNKNOWN')
  bridge.sessionId = randomUUID()
  const next = { ...binding, ...job, sessionId: bridge.sessionId }
  const after = 'b'.repeat(128)
  state.versions.push({ ...job, revision: after, report: { verdict: 'PASS' } })
  state.frozen = false
  assert.equal((await call('apply', apply)).code, 'STALE_BINDING')
  assert.equal((await call('job', next)).state, 'committed')
  assert.equal((await call('job', { ...next, action: 'bend-tip' })).code, 'REQUEST_CONFLICT')
  assert.equal((await call('apply', { ...next, planId })).code, 'REQUEST_CONFLICT')
  const verify = { ...binding, sessionId: bridge.sessionId, action: job.action, before: revision, after }
  assert.equal((await call('verify', verify)).verdict, 'PASS')
  assert.equal((await call('verify', { ...verify, after: revision })).code, 'CHECKPOINT_INVALID')
  assert.deepEqual(count(), [1, 1])
})
test('saved crops enforce the pixel policy, target allowlist and valid revision', async () => {
  for (const policy of ['none', 'region']) {
    const { call, binding, revision, api } = setup(policy)
    const input = { ...binding, revision, bounds: box(0, 0, 4, 3), layer: 1 }
    const { data, image } = await api.call('ps_preview', input)
    if (policy === 'none') {
      assert.equal(data.code, 'PIXELS_DISABLED')
      assert.equal(image, undefined)
    } else {
      assert.equal(PNG.sync.read(image).width, 4)
      assert.equal((await call('preview', { ...input, bounds: box(0, 0, 512, 512) })).code, 'REGION_REQUIRED')
      assert.equal((await call('preview', { ...input, layer: 8 })).code, 'INVALID_LAYER')
      assert.equal((await call('preview', { ...input, revision: 'e'.repeat(128) })).code, 'STALE_REVISION')
    }
  }
})

test('the real ledger accepts only one reservation and rechecks both receipt and PSD bytes after restart', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'retouch-'))
  const key = randomUUID(),
    id = 'bridge-' + key
  const server = nacl.box.keyPair(),
    panel = nacl.box.keyPair()
  const { doc, after, targets } = example()
  function save(d) {
    const imageData = { width: 1600, height: 1200, data: new Uint8ClampedArray(1600 * 1200 * 4).fill(255) }
    for (let i = 0; i < 16; i++)
      imageData.data.set(d.imageData.data.subarray(i * 64, i * 64 + 64), i * 1600 * 4)
    const bytes = writePsdBuffer({
      width: 1600,
      height: 1200,
      imageData,
      children: d.children.map((g) => (g.children ? { ...g, blendMode: 'pass through' } : g)),
    })
    return {
      bytes,
      digest: fingerprint(bytes),
      rgb: fingerprint(imageData.data.filter((_, i) => i % 4 !== 3)),
    }
  }
  const base = save(doc),
    result = save(after)
  const store = { program: { source: base.digest, targets }, readBaseline: async () => base.bytes }
  const ledger = () =>
    retouchLedger({ id, secret: server.secretKey, peer: panel.publicKey, dir, data: dir, store })
  const book = ledger()
  assert.equal((await book.load()).frozen, false)
  const requestId = randomUUID()
  const record = await book.reserve(1, requestId, base.digest)
  await assert.rejects(ledger().reserve(1, randomUUID(), base.digest), (e) => e.code === 'REQUEST_CONFLICT')
  assert.equal((await book.load()).frozen, true)
  const out = join(dir, 'Atelier-' + key + '-1.psd')
  const proof = join(dir, 'Atelier-' + key + '-1.bin')
  await writeFile(out, result.bytes, { flag: 'wx' })
  assert.equal((await book.load()).frozen, true)
  const codec = proofCodec(nacl, panel.secretKey, server.publicKey, id)
  const receipt = codec.seal({
    ...record,
    after: result.digest,
    document: 17,
    start: 1,
    end: 2,
    first: base.rgb,
    final: result.rgb,
    undo: false,
  })
  await writeFile(proof, receipt, { flag: 'wx' })
  const good = await ledger().load()
  assert.equal(good.frozen, false)
  assert.equal(good.versions[1].requestId, requestId)
  const bad = receipt.slice()
  bad[30] ^= 1
  await writeFile(proof, bad)
  assert.equal((await ledger().load()).frozen, true)
  await writeFile(proof, receipt)
  await writeFile(out, base.bytes)
  const invalid = await ledger().load()
  assert.equal(invalid.frozen, true)
  assert.equal(invalid.versions.length, 1)
})
