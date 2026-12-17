import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { inspectTrial, trialReader } from '../adapters/alternate.mjs'
import { trialCommit } from '../adapters/trial-commit.mjs'
import { sha } from '../adapters/edition.mjs'

const spec = {
  protocol: 1,
  localOnly: true,
  silent: true,
  coordinates: 'document-px',
  encoding: 'rgba8-straight-srgb',
  history: false,
  operations: ['capture'],
}
const bounds = { left: 100, top: 408, right: 196, bottom: 464 }
function fixture() {
  const original = mockReader()
  const pin = { projectId: original.projectId, doc: structuredClone(original.docs[0]) }
  const peer = {
    catalog: structuredClone(spec),
    snapshot: structuredClone(pin.doc),
    projectId: pin.projectId,
    async call(name, { key, layer, version, box }) {
      assert.equal(name, 'capture')
      const crop = layer ? this.snapshot.layers[0].bounds : box
      const rgba = new Uint8Array((crop.right - crop.left) * (crop.bottom - crop.top) * 4)
      for (let y = crop.top, i = 0; y < crop.bottom; y++)
        for (let x = crop.left; x < crop.right; x++, i += 4) {
          rgba.set(
            layer
              ? [224, 84, 48, 128]
              : y >= 420 && y < 452 && x >= 116 && x < 180
                ? [239, 169, 151, 255]
                : [255, 255, 255, 255],
            i
          )
        }
      return { key, layer, version, box: crop, rgba }
    },
  }
  return { original, pin, peer }
}
async function connect(host, pixels = 'region') {
  const call = createReader({ host, pixels, encode: (bytes) => bytes })
  const {
    data: {
      documents: [d],
      projectId,
      sessionId,
    },
  } = await call('ps_inspect', {})
  const input = { sessionId, projectId, documentRef: d.documentRef, expectedRevision: d.observedRevision }
  const {
    data: { layers },
  } = await call('ps_inspect', input)
  return { call, input, layers }
}
test('peer negotiation identifies mismatched units, versions and names before preview. History gates writing', () => {
  for (const patch of [
    { coordinates: 'points' },
    { encoding: 'rgb' },
    { protocol: 2 },
    { other: 0 },
    { silent: false },
    { localOnly: false },
    { operations: [] },
    { operations: ['capture', 'capture'] },
    { operations: ['pixels'] },
    { operations: ['arbitrary'] },
  ])
    assert.equal(inspectTrial({ ...spec, ...patch }).accepted, false)
  assert.equal(inspectTrial({ ...spec, operations: ['pixels'] }, 'pixels').preview, 'pixels')
  const trial = inspectTrial(spec)
  assert.equal(trial.pressure, false)
  assert.deepEqual(trial.missing, ['history', 'mark', 'result'])
  assert.equal(inspectTrial({ ...spec, operations: ['capture', 'mark', 'result'] }).stamp, false)
})
test('same reader kernel on two copies. Composite, origin, isolated layer, half scale, explicit switch back', async () => {
  const { original, pin, peer } = fixture()
  const a = await connect(original),
    b = await connect(trialReader(peer, pin))
  assert.notEqual(a.input.documentRef, b.input.documentRef)
  for (const scale of [1, 0.5])
    for (const layer of [false, true]) {
      const show = (c) =>
        c.call('ps_preview', {
          ...c.input,
          bounds,
          scale,
          ...(layer ? { layerRef: c.layers[0].layerRef } : {}),
        })
      const left = await show(a),
        right = await show(b)
      assert.ok(left.image && right.image)
      assert.deepEqual(left.image, right.image)
    }
  const back = await connect(original)
  assert.equal((await back.call('ps_inspect', b.input)).data.code, 'STALE_BINDING')
  assert.deepEqual(
    (await back.call('ps_preview', { ...back.input, bounds })).image,
    (await a.call('ps_preview', { ...a.input, bounds })).image
  )
  assert.deepEqual(original.docs[0], pin.doc)
})
test('drift, unexpected payloads and missing tiles cannot be passed as verified frames', async () => {
  for (const change of [
    { version: '2' },
    { key: 'b' },
    { layer: 'mark' },
    { extra: 1 },
    { box: { ...bounds, left: 101 } },
    { rgba: new Uint8Array() },
  ]) {
    const { peer, pin } = fixture()
    const respond = peer.call.bind(peer)
    peer.call = async (...args) => ({ ...(await respond(...args)), ...change })
    const { call, input } = await connect(trialReader(peer, pin))
    const r = await call('ps_preview', { ...input, bounds })
    assert.equal(r.data.status, 'error')
    assert.equal(r.image, undefined)
  }
})
test('disabled preview is never dispatched. Timeout, cancelled or stale requests produce no fallback', async () => {
  const { peer, pin } = fixture()
  let calls = 0
  peer.call = () => {
    calls++
    return new Promise(() => {})
  }
  const host = trialReader(peer, pin, { ms: 20 })
  for (const [pixels, code] of [
    ['none', 'PIXELS_DISABLED'],
    ['region', 'UNAVAILABLE'],
  ]) {
    const { call, input } = await connect(host, pixels)
    assert.equal((await call('ps_preview', { ...input, bounds })).data.code, code)
  }
  await assert.rejects(host.read(pin.doc, null, bounds, AbortSignal.abort()), { code: 'CANCELLED' })
  peer.snapshot.layers[0].name = 'changed'
  await assert.rejects(host.list(), { code: 'STALE_REVISION' })
  peer.catalog.coordinates = 'pt'
  await assert.rejects(host.list(), { code: 'UNSUPPORTED_TOOL' })
  assert.equal(calls, 1)
})

async function canary() {
  const base = Buffer.alloc(64, 250),
    copy = Buffer.from(base)
  const expected = Buffer.from(base)
  expected[7] = 84
  const project = randomUUID(),
    key = randomUUID()
  const plan = { slot: randomUUID(), project, copy: key, before: sha(base), after: sha(expected) }
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'trial-'))
  const peer = {
    catalog: { ...spec, history: true, operations: ['capture', 'mark', 'result'] },
    projectId: project,
    snapshot: { key, version: plan.before },
    writes: 0,
    async call(name, query) {
      if (name === 'result') return this.proof
      assert.equal(name, 'mark')
      this.writes++
      copy[7] = 84
      this.snapshot.version = sha(copy)
      this.proof = { ...query, history: 1, outcome: 'committed' }
      return this.lose ? new Promise(() => {}) : this.proof
    },
  }
  const config = { dir, secret: randomBytes(32), plan, peer, ms: 30 }
  return { peer, base, copy, expected, config, start: () => trialCommit(config) }
}
test('one writer per canary. Missing history stops before intent and concurrent sessions cannot double stamp', async () => {
  const { peer, base, copy, expected, start } = await canary()
  peer.catalog.history = false
  await assert.rejects(start().dispatch(), { code: 'UNSUPPORTED_TOOL' })
  assert.equal(await start().reconcile(), 'unused')
  peer.catalog.history = true
  const results = await Promise.allSettled([start().dispatch(), start().dispatch()])
  assert.equal(results.filter((x) => x.value === 'committed').length, 1)
  assert.equal(peer.writes, 1)
  assert.deepEqual(copy, expected)
  assert.equal(base[7], 250)
})
test('lost receipt survives new owner. Require matching proof before release and never reapply', async () => {
  const { peer, start, config } = await canary()
  peer.lose = true
  await assert.rejects(start().dispatch(), { code: 'UNKNOWN' })
  await assert.rejects(start().dispatch(), { code: 'UNKNOWN' })
  const good = structuredClone(peer.proof)
  for (const patch of [
    { ticket: 'f'.repeat(64) },
    { history: 2 },
    { copy: randomUUID() },
    { after: config.plan.before },
    { unexpected: true },
  ]) {
    peer.proof = { ...good, ...patch }
    await assert.rejects(start().reconcile(), { code: 'UNKNOWN' })
  }
  peer.proof = good
  await assert.rejects(trialCommit({ ...config, secret: randomBytes(32) }).reconcile(), { code: 'UNKNOWN' })
  const child = fileURLToPath(new URL('./fixtures/resume-trial.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [child], {
    windowsHide: true,
    timeout: 7000,
    encoding: 'utf8',
    input: JSON.stringify({ dir: config.dir, plan: config.plan, peer, key: config.secret.toString('hex') }),
  })
  assert.equal(output.trim(), 'committed')
  assert.equal(await start().reconcile(), 'committed')
  await assert.rejects(start().dispatch(), { code: 'REQUEST_CONFLICT' })
  assert.equal(peer.writes, 1)
})
