import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { writePsdBuffer } from 'ag-psd'
import { nativeOps, planNative, verifyNative } from '../adapters/native-edit.mjs'

const curves = {
  type: 'curves',
  name: 'Lift',
  points: [
    [0, 0],
    [5, 5],
    [18, 22],
    [44, 51],
    [86, 97],
    [148, 158],
    [220, 223],
    [255, 250],
  ],
}
const levels = { type: 'levels', name: 'Map', input: [10, 252], gamma: 0.97, output: [3, 249] }
const group = { type: 'group', name: 'Grade' }
const original = { id: 1, name: 'Original' }
const curve = curves.points.map(([input, output]) => ({ input, output }))
const channel = {
  shadowInput: 10,
  highlightInput: 252,
  midtoneInput: 0.97,
  shadowOutput: 3,
  highlightOutput: 249,
}
const lift = { id: 2, name: curves.name, adjustment: { type: 'curves', channels: [curve] } }
const map = { id: 3, name: levels.name, adjustment: { type: 'levels', channels: [channel] } }
const psd = (...children) => writePsdBuffer({ width: 4, height: 4, children: [original, ...children] })
const host = (...ops) => ({
  host: '25.9.0',
  originalsIntact: true,
  restored: true,
  undo: true,
  redo: true,
  reopened: true,
  results: ops.map(({ type, name }, i) => ({ id: i + 2, type, name })),
})

test('RGB tone coordinates do not enter canvas bounds or require painted pixels', () => {
  const request = [curves, levels, group]
  const plan = planNative(psd(), request)
  assert.deepEqual(plan.spec.ops, request)
  const output = psd({ id: 4, name: group.name, children: [lift, map] })
  const log = host(...request)
  const proof = verifyNative(plan, output, log)
  assert.deepEqual(proof.results[0], { ...log.results[0], points: curves.points })
  assert.deepEqual(proof.results[1], { ...levels, id: 3 })
  assert.equal(proof.after, 4)
})

test('reject unordered, non-byte, oversized, ambiguous or executable tone inputs', () => {
  for (const points of [
    [[0, 0]],
    Array.from({ length: 17 }, (_, i) => [i, 0]),
    [
      [0, 0],
      [0, 8],
    ],
    [
      [255, 0],
      [4, 255],
    ],
    [
      [0, -1],
      [255, 255],
    ],
    [
      [0, 0],
      [256, 255],
    ],
    [
      [0.2, 5],
      [180, 245],
    ],
    [
      [0, 5],
      [240, NaN],
    ],
    [
      [0, 0],
      [255, 255, 1],
    ],
    [
      [0, 0],
      [200, { _obj: 'delete' }],
    ],
  ])
    assert.equal(nativeOps.safeParse([{ ...curves, points }]).success, false)
  for (const op of [
    { ...curves, source: original.name },
    { ...curves, _target: [{ _ref: 'document' }] },
    { ...curves, ['__proto__']: { _obj: 'open' } },
    { ...levels, adjustment: [{ _obj: 'applyImageEvent' }] },
    { ...levels, channel: 'red' },
    { ...levels, input: [80, 80] },
    { ...levels, input: [0, 256] },
    { ...levels, output: [254, 12] },
    { ...levels, output: [-1, 255] },
    ...[0.09, 10, 1.025, 0.9699999999999999, Infinity, '1'].map((gamma) => ({ ...levels, gamma })),
  ])
    assert.equal(nativeOps.safeParse([op]).success, false)
  assert.throws(() => planNative(psd(), [{ ...levels, name: original.name }]), /NAME_CONFLICT/)
})

test('neutral levels survive trimmed PSD channels and omitted defaults', () => {
  const op = { type: 'levels', name: levels.name, input: [0, 255] }
  const plan = planNative(psd(), [op])
  const output = psd({ id: 2, name: op.name, adjustment: { type: 'levels', channels: [] } })
  assert.deepEqual(verifyNative(plan, output, host(op)).results[0], {
    ...op,
    id: 2,
    gamma: 1,
    output: [0, 255],
  })
})

test('PSD records take precedence over claimed settings and reject extra channel effects', () => {
  const plan = planNative(psd(), [curves, levels])
  const log = host(curves, levels)
  Object.assign(log.results[0], curves)
  Object.assign(log.results[1], levels)
  for (const adjustment of [
    undefined,
    map.adjustment,
    { type: 'curves', channels: [curve.slice(1)] },
    { type: 'curves', channels: [curve.with(4, { input: 86, output: 98 })] },
    { type: 'curves', channels: [curve, curve] },
    { type: 'curves', values: [Array.from({ length: 256 }, (_, i) => i)] },
  ]) {
    assert.throws(() => verifyNative(plan, psd({ ...lift, adjustment }, map), log), /ADJUSTMENT_DRIFT/)
  }
  for (const channels of [
    [],
    [channel, channel],
    [{ ...channel, shadowInput: 9 }],
    [{ ...channel, midtoneInput: 0.98 }],
    [{ ...channel, highlightOutput: 250 }],
  ]) {
    const edited = { ...map, adjustment: { type: 'levels', channels } }
    assert.throws(() => verifyNative(plan, psd(lift, edited), log), /ADJUSTMENT_DRIFT/)
  }
  const next = planNative(psd(lift), [levels])
  const drift = { ...lift, adjustment: { type: 'curves', channels: [curve.slice(1)] } }
  assert.throws(() => verifyNative(next, psd(drift, map), host(levels)), /STACK_DRIFT/)
})

async function readProbe(mocks = {}) {
  const source = await readFile(new URL('../probe/native.js', import.meta.url), 'utf8')
  return runInNewContext('(async()=>{' + source + '\nreturn {adjustmentType, toolRestored}})()', {
    u: { storage: { localFileSystem: { getPluginFolder() {} } } },
    core: { executeAsModal() {} },
    log: {},
    publish() {},
    check: assert.ok,
    ...mocks,
  })
}

test('native probe constructs fixed composite adjustment descriptors without any host access', async () => {
  const { adjustmentType: describe } = await readProbe()
  const [c, l] = structuredClone([describe(curves), describe(levels)])
  const composite = { _ref: 'channel', _enum: 'channel', _value: 'composite' }
  assert.equal(c._obj, 'curves')
  assert.deepEqual(c.adjustment, [
    {
      _obj: 'curvesAdjustment',
      channel: composite,
      curve: curves.points.map(([horizontal, vertical]) => ({ _obj: 'paint', horizontal, vertical })),
    },
  ])
  assert.equal(l._obj, 'levels')
  const { input, gamma, output } = levels
  assert.deepEqual(l.adjustment, [{ _obj: 'levelsAdjustment', channel: composite, input, gamma, output }])
  assert.throws(() => describe({ type: 'delete' }), /INVALID_ADJUSTMENT/)
})

test('closing the last tab allows only a short wait for the exact original tool revision', async () => {
  for (const [matchAt, expected, reads] of [
    [1, true, 1],
    [4, true, 4],
    [5, false, 4],
  ]) {
    let snapshots = 0,
      waits = 0
    const { toolRestored } = await readProbe({
      controller: {
        snapshot: () => ({ revision: ++snapshots === matchAt ? 'prior' : 'changed' }),
      },
      setTimeout(done, delay) {
        assert.equal(delay, 100)
        waits++
        done()
      },
    })
    assert.equal(await toolRestored({ revision: 'prior' }), expected)
    assert.equal(snapshots, reads)
    assert.equal(waits, reads - 1)
  }
})
