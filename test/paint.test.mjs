import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import { layout } from '../core/batch.mjs'
import { pathCase } from '../scripts/path-case.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { toolsFor, ReadError } from '../core/contracts.mjs'

const source = await readFile('apps/uxp/paint.js', 'utf8')
const layer = { op: 'layer.create', name: '测试色块', position: 'top' }
const bounds = { left: 10, top: 20, right: 14, bottom: 23 }
const fill = { op: 'pixel.fillRect', target: 'created', bounds, rgb: [19, 71, 214] }
const operations = [layer, fill]
test('independent panel validation rejects edits to old layers, excess area, overlaps, bad channels and injected fields', () => {
  for (const ops of [
    [],
    [fill],
    [layer, layer],
    [{ ...layer, name: ' ' }],
    [{ ...layer, position: 'bottom' }],
    [layer, { ...fill, target: 'old' }],
    [layer, { ...fill, rgb: [0, 1, 256] }],
    [layer, fill, fill],
    [layer, { ...fill, bounds: { ...bounds, left: -1 } }],
    [layer, { ...fill, bounds: { ...bounds, right: 1025 } }],
    [layer, { ...fill, bounds: { ...bounds, top: 22.5 } }],
    [layer, { ...fill, bounds: { ...bounds, left: 14 } }],
    [layer, { ...fill, bounds: { ...bounds, right: 300, bottom: 300 } }],
    [layer, { ...fill, script: 'x' }],
    [layer, ...Array(9).fill(fill)],
  ])
    assert.equal(layout(ops), null)
  assert.equal(layout(operations).pixels, 12)
  assert.equal(layout([layer]).bufferBytes, 0)
})
async function fixture(pathFill = false) {
  const host = mockReader()
  host.docs.length = 1
  const doc = host.docs[0]
  doc.layers.forEach((l, i) => (l.selected = i === 0))
  doc.work = { key: randomUUID(), origin: 'copy', paths: 4, active: true, batches: 0 }
  host.pathFill = pathFill
  host.document = async () => assert.fail()
  let t = 2000,
    attempts = 0
  host.paint = async (args, signal, validate) => {
    attempts++
    doc.version = '2'
    doc.work.batches++
    const path = args.operations[1]?.op === 'path.fill'
    if (path && args.operations[1].keep) doc.work.paths++
    const top = { ...doc.layers[0], key: '7', name: args.operations[0].name, bounds }
    doc.layers[0].selected = false
    doc.layers.unshift(top)
    return validate({
      docs: host.docs,
      layerKey: '7',
      ...(path ? { pathsVerified: true, paintedPixels: 3072 } : {}),
      layerVerified: true,
      compositeVerified: true,
      structureVerified: true,
      outcome: 'committed',
    })
  }
  const call = createReader({ host, now: () => t })
  const {
    data: {
      projectId,
      sessionId,
      documents: [{ documentRef, observedRevision }],
    },
  } = await call('ps_inspect', {})
  const target = {
    projectId,
    sessionId,
    documentRef,
    expectedRevision: observedRevision,
    workKey: doc.work.key,
  }
  const plan = async () => (await call('ps_plan', { ...target, operations })).data
  const apply = async (p, requestId = randomUUID(), overrides = {}) =>
    (await call('ps_apply', { ...target, requestId, planId: p.planId, ...overrides })).data
  return {
    host,
    doc,
    call,
    target,
    plan,
    apply,
    attempts: () => attempts,
    expire: () => {
      t += 90001
    },
  }
}
test('only a path-enabled host can plan a compound path, verify the path delta and bind a receipt', async () => {
  for (const enabled of [false, true])
    for (const keep of [false, true]) {
      const f = await fixture(enabled)
      const capabilities = (await f.call('ps_capabilities', {})).data.paint
      assert.equal(capabilities.operations.includes('path.fill'), enabled)
      assert.equal(JSON.stringify(toolsFor(f.host)).includes('path.fill'), enabled)
      const plan = (await f.call('ps_plan', { ...f.target, operations: pathCase(keep) })).data
      if (!enabled) {
        assert.equal(plan.code, 'INVALID_ARGUMENT')
        assert.equal(f.attempts(), 0)
        continue
      }
      assert.equal(plan.status, 'ok')
      assert.equal(plan.retainedPaths, Number(keep))
      assert.equal(plan.pixelCount, 'upperBound')
      const requestId = randomUUID()
      const proof = await f.apply(plan, requestId)
      assert.equal(proof.status, 'ok')
      assert.equal(proof.work.paths, 4 + Number(keep))
      assert.equal(proof.paintedPixels, 3072)
      assert.deepEqual(proof.appliedOps, ['layer.create', 'path.fill'])
      assert.equal((await f.apply(plan, requestId)).replayed, true)
      assert.equal(f.attempts(), 1)
    }
})
test('a missing retained path or unverified native pixels cannot confirm a commit', async () => {
  for (const tamper of [
    (p) => p.docs[0].work.paths--,
    (p) => (p.pathsVerified = false),
    (p) => (p.paintedPixels = 25201),
  ]) {
    const f = await fixture(true)
    const paint = f.host.paint
    f.host.paint = (a, s, validate) =>
      paint(a, s, (p) => {
        tamper(p)
        return validate(p)
      })
    const plan = (await f.call('ps_plan', { ...f.target, operations: pathCase(true) })).data
    assert.equal((await f.apply(plan)).code, 'UNKNOWN')
  }
})
test('plans leave state untouched and cannot escape their work, revision or lifetime', async () => {
  const f = await fixture()
  assert.equal(toolsFor(f.host).length, 6)
  const snapshot = JSON.stringify(f.doc)
  const p = await f.plan()
  assert.equal(p.pixels, 12)
  assert.deepEqual(p.appliedOps, [])
  assert.equal(JSON.stringify(f.doc), snapshot)
  assert.equal((await f.apply(p, randomUUID(), { workKey: randomUUID() })).code, 'STALE_BINDING')
  f.expire()
  assert.equal((await f.apply(p)).code, 'PLAN_EXPIRED')
  const stale = await f.plan()
  f.doc.version = 'changed'
  assert.equal((await f.apply(stale)).code, 'STALE_REVISION')
  assert.equal(f.attempts(), 0)
})
test('execution is single-use and repeat requests get receipts without repainting', async () => {
  const f = await fixture(),
    p = await f.plan(),
    id = randomUUID()
  const fresh = await f.apply(p, id)
  assert.equal(fresh.status, 'ok')
  assert.equal(fresh.changedLayerRefs.length, 1)
  assert.equal((await f.apply(p, id)).replayed, true)
  assert.equal((await f.apply(p, id, { planId: randomUUID() })).code, 'REQUEST_CONFLICT')
  assert.equal((await f.apply(p)).code, 'PLAN_EXPIRED')
  assert.equal(f.attempts(), 1)
})
test('deleting a layer, changing the active target or changing the selection invalidates a plan', async () => {
  for (const mutate of [
    (d) => d.layers.pop(),
    (d) => (d.work.active = false),
    (d) => (d.selection = bounds),
    (d) => (d.layers[0].locks.all = true),
  ]) {
    const f = await fixture()
    const plan = await f.plan()
    mutate(f.doc)
    assert.equal((await f.apply(plan)).code, 'STALE_REVISION')
    assert.equal(f.attempts(), 0)
  }
})
test('stale target, invalid operation and unverified response never report a commit', async () => {
  const f = await fixture()
  assert.equal(
    (await f.call('ps_plan', { ...f.target, workKey: randomUUID(), operations })).data.code,
    'PROTECTED'
  )
  assert.equal(
    (await f.call('ps_plan', { ...f.target, operations: [layer, { ...fill, target: 'base' }] })).data.code,
    'INVALID_ARGUMENT'
  )
  const p = await f.plan()
  f.host.paint = async (a, s, validate) => validate({ docs: [f.doc], outcome: 'committed' })
  const result = await f.apply(p)
  assert.equal(result.code, 'UNKNOWN')
  assert.equal(result.appliedOps, null)
})
test('verified rollback is different from unknown work or preflight refusal', async () => {
  const f = await fixture()
  f.host.paint = async (a, s, validate) =>
    validate({
      docs: [f.doc],
      outcome: 'rolledBack',
      structureVerified: true,
      compositeVerified: true,
      cancelled: true,
    })
  const rolled = await f.apply(await f.plan())
  assert.equal(rolled.code, 'CANCELLED')
  assert.equal(rolled.rollback, true)
  assert.deepEqual(rolled.appliedOps, [])
  f.host.paint = async () => {
    throw new ReadError('BUSY')
  }
  assert.equal((await f.apply(await f.plan())).code, 'BUSY')
})
async function simulate(mode, live = false) {
  const redraws = []
  let cancelled = false,
    put = 0,
    disposed = 0,
    commits = [],
    bytes = null
  const old = { name: 'protected', id: 1 }
  const doc = {
    id: 7,
    width: 1024,
    height: 1024,
    artboards: [],
    mode: 'RGBColorMode',
    bitsPerChannel: 'bitDepth8',
    colorProfileName: 'sRGB IEC61966-2.1',
    layers: [old],
    activeLayers: [old],
    activeHistoryState: { id: 42 },
    selection: {},
    channels: [1, 2, 3],
    activeChannels: [1, 2, 3],
    async createLayer({ name }) {
      const l = { name, id: 2, kind: 'pixel', visible: true, opacity: 100, boundsNoEffects: bounds }
      this.layers.unshift(l)
      this.activeLayers = [l]
      return l
    },
  }
  const app = { activeDocument: doc }
  const imaging = {
    async createImageDataFromBuffer(b) {
      return {
        bytes: b,
        dispose() {
          disposed++
        },
      }
    },
    async putPixels({ documentID, layerID, imageData }) {
      assert.equal(documentID, 7)
      assert.equal(layerID, 2)
      put++
      bytes = imageData.bytes.slice()
      if (mode === 'fault') throw Error('injected')
      if (mode === 'cancel') cancelled = true
    },
    async getPixels({ sourceBounds: b, layerID, colorProfile }) {
      const width = b.right - b.left,
        height = b.bottom - b.top
      const data = layerID ? bytes.slice() : new Uint8Array(width * height * 4).fill(255)
      if (bytes && !layerID) {
        for (let y = 0; y < 3; y++) data.set(bytes.subarray(y * 16, y * 16 + 16), ((20 + y) * width + 10) * 4)
        if (mode === 'spill') data[0] = 0
      }
      if (layerID && mode === 'raw') data[1] = 5
      return {
        level: 0,
        sourceBounds: b,
        imageData: {
          colorProfile,
          width,
          height,
          components: 4,
          getData: async () => data,
          dispose() {
            disposed++
          },
        },
      }
    },
  }
  const ctx = {
    hostControl: {
      suspendHistory: async () => 123,
      resumeHistory: async (token, commit) => {
        assert.equal(token, 123)
        commits.push(commit)
        if (!commit) {
          doc.layers = [old]
          doc.activeLayers = [old]
          bytes = null
        } else doc.activeHistoryState.id = 43
      },
    },
  }
  const core = {
    async redrawDocument({ documentID }) {
      redraws.push(documentID)
      if (mode === 'redraw-error') throw Error('Redraw failed')
      if (mode === 'lost-lease') cancelled = true
    },
  }
  const frames = await readFile('apps/uxp/live.js', 'utf8')
  const { preparePlane, performPaint } = runInNewContext(
    frames + '\n' + source + '\n;({preparePlane,performPaint})',
    {
      require: () => ({ app, imaging, core }),
      liveToggle: { checked: live },
      layout,
    }
  )
  const proof = await performPaint(
    ctx,
    doc,
    operations,
    preparePlane(operations),
    () => !cancelled,
    Date.now() + 90000,
    () => {}
  )
  return { proof, commits, put, disposed, doc, redraws }
}
for (const mode of ['commit', 'fault', 'cancel', 'spill', 'raw']) {
  test('native transaction guards ' + mode, async () => {
    const { proof, commits, put, disposed, doc, redraws } = await simulate(mode)
    assert.deepEqual(redraws, [])
    assert.equal(put, 1)
    assert.deepEqual(commits, [mode === 'commit'])
    assert.equal(proof.outcome, mode === 'commit' ? 'committed' : 'rolledBack')
    assert.equal(doc.layers.length, mode === 'commit' ? 2 : 1)
    assert.equal(doc.layers.at(-1).id, 1)
    assert.ok(disposed >= 3)
  })
}
for (const mode of ['commit', 'redraw-error', 'lost-lease']) {
  test('live redraw stays inside the guarded history transaction: ' + mode, async () => {
    const { proof, commits, put, doc, redraws } = await simulate(mode, true)
    assert.equal(put, 1)
    assert.deepEqual(redraws, [7])
    assert.deepEqual(commits, [mode === 'commit'])
    assert.equal(proof.outcome, mode === 'commit' ? 'committed' : 'rolledBack')
    assert.equal(doc.layers.at(-1).id, 1)
    if (mode === 'lost-lease') assert.equal(proof.cancelled, true)
  })
}
