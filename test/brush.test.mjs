import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { pathGeometry } from '../core/drawing/path.mjs'
import { strokeGeometry, validTrial, widths } from '../core/drawing/stroke.mjs'
import { layout } from '../core/batch.mjs'
import { toolsFor } from '../core/contracts.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'

const code = await readFile('apps/uxp/brush.js', 'utf8')
const geometry = pathGeometry(),
  compileStroke = strokeGeometry(geometry)
const layer = { op: 'layer.create', position: 'top', name: 'Calibrated brush' }
const assetRevision = 'a'.repeat(128)
const stroke = {
  op: 'brush.stroke',
  preset: 'hard-round',
  assetRevision,
  keep: true,
  target: 'created',
  pressure: false,
  curve: [
    [72, 342],
    [192, 48],
    [320, 472],
    [440, 182],
  ],
}
const trial = Array(19).fill(32)
const taper = [3.6, 7, 10, 13, 16, 19, 22, 25, 28, 31, 28, 25, 22, 19, 16, 13, 10, 7, 3.7]
const prepare = runInNewContext((await readFile('apps/uxp/paint.js', 'utf8')) + '\npreparePlane', {
  layout,
  geometry,
  compileStroke,
})
test('brush geometry is opt-in and uses the correct open handles and a narrow influence envelope', () => {
  assert.equal(layout([layer, stroke], geometry.compile), null)
  assert.throws(() => prepare([layer, stroke], true), /PROTECTED/)
  const p = prepare([layer, stroke], true, true)
  assert.deepEqual(p.parts[0].points[0].outgoing, [192, 48])
  assert.deepEqual(p.parts[0].points[1].incoming, [320, 472])
  assert.equal(p.parts[0].closed, false)
  assert.equal(p.pixels, 81600)
  assert.equal(p.brush.diameter, 32)
  assert.equal(p.mask[0], 0)
  assert.equal(p.mask[180 * 408 + 20], 2)
  assert.deepEqual(p.rgb, [40, 40, 40])
})
test('reject uncalibrated presets, partial or mixed operations, arbitrary descriptors and unsafe bounds before modal access', () => {
  for (const data of [
    { op: 'brush.load' },
    { target: 'active' },
    { diameter: 55 },
    { pressure: 1 },
    { keep: 'true' },
    { assetRevision: 'old' },
    { preset: '硬边圆' },
    { curve: [[1, 1]] },
    { payload: {} },
    { rgb: [1, 2, 3] },
    {
      curve: [
        [1, 1],
        [120, 50],
        [300, 500],
        [440, 182],
      ],
    },
    {
      curve: [
        [50, 50],
        [60, 80],
        [62, 130],
        [57, 60],
      ],
    },
    {
      curve: [
        [50, 50],
        [50, 60],
        [700, 700],
        [800, 800],
      ],
    },
    {
      curve: [
        [50, 50],
        [0.5, 40],
        [90, 90],
        [100, 100],
      ],
    },
    {
      curve: [
        [50, 50],
        [NaN, 40],
        [90, 90],
        [100, 100],
      ],
    },
    {
      curve: [
        [50, 50],
        [50, 50],
        [90, 90],
        [100, 100],
      ],
    },
  ]) {
    const ops = [layer, { ...stroke, ...data }]
    assert.equal(layout(ops, geometry.compile, compileStroke), null)
    assert.throws(() => prepare(ops, true, true), /PROTECTED/)
  }
  assert.equal(layout([layer, stroke, stroke], geometry.compile, compileStroke), null)
})
test('trial checks all nineteen sections and rejects a false taper or an isolated gap', () => {
  const sensitive = { ...stroke, preset: 'pressure-round', pressure: true }
  assert.ok(validTrial(stroke, trial))
  assert.ok(validTrial(sensitive, taper))
  assert.ok(validTrial({ ...stroke, pressure: true }, trial))
  assert.ok(!validTrial(sensitive, trial))
  assert.ok(!validTrial(sensitive, taper.with(5, 25)))
  assert.ok(!validTrial(stroke, trial.with(4, NaN)))
  assert.ok(!validTrial(stroke, trial.slice(1)))
  assert.throws(() => widths(Array(4).fill([20, 20]), assert.fail))
})
// Replace the two digests for each simulated host. The
// production snapshot, preset selection and restoration code runs unchanged.
function simulated(version = '25.9.0', uiLocale = 'zh_CN', profile = version) {
  const hash = (bytes) => createHash('sha512').update(bytes).digest()
  const hex = (b) => Buffer.from(b).toString('hex')
  const names = ['硬边圆', '硬边圆压力大小']
  const options = (i, host = profile) => ({ tip: i, d: 32, host })
  const digests = ['25.9.0', '28.0.0'].flatMap((v) =>
    [0, 1].map((i) => hex(hash(JSON.stringify(options(i, v)))))
  )
  let k = 0
  const src = code.replace(/[a-f0-9]{128}/g, () => digests[k++])
  assert.equal(k, 4)
  const state = { current: 1, names: [...names, 'Local private preset'], tool: 'paintbrushTool', events: [] }
  const app = {
    foregroundColor: { rgb: { hexValue: '282828' } },
    backgroundColor: { rgb: { hexValue: 'FFFFFF' } },
  }
  const action = {
    async batchPlay([d]) {
      if (d._obj === 'get')
        return d._target[0]._property === 'tool'
          ? [{ tool: { _enum: state.tool }, currentToolOptions: options(state.current) }]
          : [{ presetManager: [{ _obj: 'brush', name: state.names }] }]
      state.events.push(d._obj)
      if (d._obj === 'select') {
        const i = names.indexOf(d._target[0]._name)
        if (state.restoreFail && i === 1) throw Error('restore')
        state.current = state.badPreset && i === 0 ? 8 : i
        if (state.changeColor && !i) app.foregroundColor = { rgb: { hexValue: '123456' } }
      } else assert.equal(d.to.diameter._value, 32)
      return [{}]
    },
  }
  const api = runInNewContext(src + '\nbrushController()', {
    require: (id) =>
      id === 'uxp'
        ? { host: { version, uiLocale } }
        : { app, action, constants: { ToolType: { BRUSH: 'brush' } } },
    hex,
    nacl: { hash },
    validTrial,
  })
  return { api, state, app }
}
test('2027 round brushes restore exactly and refuse the 2024 profile, other locales and unknown hosts', async () => {
  const { api, state } = simulated('28.0.0')
  const initial = await api.assets()
  assert.ok(initial.canRestore)
  await api.stroke({ ...stroke, assetRevision: initial.revision }, () => ({ strokePath() {} }))
  assert.equal(state.current, 1)
  assert.equal((await api.assets()).revision, initial.revision)
  for (const sim of [
    simulated('28.0.0', 'zh_CN', '25.9.0'),
    simulated('25.9.0', 'zh_CN', '28.0.0'),
    simulated('28.0.0', 'en_US'),
    simulated('27.0.0'),
  ]) {
    assert.equal((await sim.api.assets()).canRestore, false)
    assert.deepEqual(sim.state.events, [])
  }
})
test('preset inventory filters unrelated names, detects duplicate and missing resources without a write', async () => {
  const { api, state } = simulated()
  const a = await api.assets()
  assert.equal(a.canRestore, true)
  assert.doesNotMatch(JSON.stringify(a), /Local private preset/)
  for (const [names, code] of [
    [['硬边圆压力大小'], 'BRUSH_MISSING'],
    [['硬边圆', '硬边圆', '硬边圆压力大小'], 'BRUSH_AMBIGUOUS'],
  ]) {
    state.names = names
    await assert.rejects(api.stroke(stroke, assert.fail), { message: code })
  }
  assert.equal(state.events.length, 0)
})
test('a revision change invalidates the trial and refuses stale input before preset selection', async () => {
  const { api, state } = simulated()
  const a = await api.assets()
  const op = { ...stroke, assetRevision: a.revision }
  api.acceptTrial(op, trial)
  assert.equal((await api.assets()).trial[0], 1)
  state.names.reverse()
  assert.equal((await api.assets()).trial[0], 0)
  await assert.rejects(api.stroke(op, assert.fail), /STALE_ASSET/)
  state.tool = 'eyedropperTool'
  const b = await api.assets()
  assert.equal(b.canRestore, false)
  await assert.rejects(api.preflight({ ...op, assetRevision: b.revision }), /BRUSH_STATE/)
  assert.deepEqual(state.events, [])
})
test('verify actual brush fingerprint and restore the prior settings after a color change, failure, or cancellation', async () => {
  for (const mode of ['ok', 'badPreset', 'changeColor', 'cancel', 'restoreFail']) {
    const { api, state, app } = simulated()
    const a = await api.assets()
    state[mode] = true
    let count = 0
    const run = api.stroke({ ...stroke, assetRevision: a.revision }, () => ({
      strokePath(tool, pressure) {
        assert.equal(tool, 'brush')
        assert.equal(pressure, false)
        count++
        if (state.cancel) throw Error('CANCELLED')
      },
    }))
    if (mode === 'ok') await run
    else
      await assert.rejects(run, {
        message: mode === 'cancel' ? 'CANCELLED' : mode === 'restoreFail' ? 'BRUSH_RESTORE' : 'BRUSH_STATE',
      })
    if (mode !== 'restoreFail') assert.equal((await api.assets()).revision, a.revision)
    assert.equal(count, mode === 'badPreset' || mode === 'changeColor' ? 0 : 1)
    assert.equal(app.foregroundColor.rgb.hexValue, '282828')
  }
})

async function fixture() {
  const host = mockReader()
  host.docs.length = 1
  const doc = host.docs[0]
  doc.layers.forEach((l, i) => (l.selected = i === 0))
  doc.work = { key: randomUUID(), origin: 'copy', active: true, paths: 4, batches: 0 }
  host.pathFill = true
  host.document = assert.fail
  host.paint = assert.fail
  assert.ok(!toolsFor(host).some((t) => t.name === 'ps_assets'))
  const catalog = { revision: assetRevision, canRestore: true, counts: [1, 1], trial: [0, 0] }
  host.assets = async () => catalog
  const call = createReader({ host })
  const { projectId, sessionId, documents } = (await call('ps_inspect', {})).data
  const base = { projectId, sessionId }
  const target = {
    ...base,
    workKey: doc.work.key,
    documentRef: documents[0].documentRef,
    expectedRevision: documents[0].observedRevision,
  }
  const plan = async () => (await call('ps_plan', { ...target, operations: [layer, stroke] })).data
  const apply = async (p) =>
    (await call('ps_apply', { ...target, requestId: randomUUID(), planId: p.planId })).data
  return { call, host, catalog, base, plan, apply, doc }
}
test('MCP checks availability twice, reports the right failure and never dispatches stale plans', async () => {
  for (const [patch, code] of [
    [{ counts: [0, 1] }, 'BRUSH_MISSING'],
    [{ counts: [2, 1] }, 'BRUSH_AMBIGUOUS'],
    [{ canRestore: false }, 'BRUSH_STATE'],
    [{ revision: 'b'.repeat(128) }, 'STALE_ASSET'],
  ]) {
    const f = await fixture()
    const plan = await f.plan()
    assert.equal(plan.brush.trial, 'rollback')
    Object.assign(f.catalog, patch)
    const list = (await f.call('ps_assets', f.base)).data
    if (code !== 'STALE_ASSET') assert.equal(list.presets[0].status, code)
    assert.equal((await f.plan()).code, code)
    assert.equal((await f.apply(plan)).code, code)
    assert.equal((await f.call('ps_assets', { ...f.base, name: 'secret' })).data.code, 'INVALID_ARGUMENT')
  }
})
test('native commits require verified restoration, path delta, pixels and a calibrated trial receipt', async () => {
  for (const tamper of [
    {},
    { toolRestored: false },
    { trialWidths: taper },
    { strokeWidths: trial.slice(1) },
  ]) {
    const f = await fixture()
    f.host.paint = async (args, signal, validate) => {
      const d = f.doc
      d.version = '2'
      d.work.batches++
      d.work.paths++
      d.layers[0].selected = false
      d.layers.unshift({ ...d.layers[0], key: '77', name: layer.name, selected: true })
      return validate({
        docs: [d],
        outcome: 'committed',
        layerVerified: true,
        layerKey: '77',
        compositeVerified: true,
        structureVerified: true,
        pathsVerified: true,
        toolRestored: true,
        paintedPixels: 17983,
        trialWidths: trial,
        strokeWidths: trial,
        ...tamper,
      })
    }
    const result = await f.apply(await f.plan())
    if (Object.keys(tamper).length) assert.equal(result.code, 'UNKNOWN')
    else assert.deepEqual(result.appliedOps, ['layer.create', 'brush.stroke'])
  }
})
