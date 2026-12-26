import test from 'node:test'
import assert from 'node:assert/strict'
import { softenCommand } from '../core/drawing/soften.mjs'
const active = { host: '25.9.0', active: 33, count: 1, safe: true, selection: false }
const request = { layer: 33, radius: 1.5 }
test('silent commands match both UI captures in document pixels', () => {
  assert.deepEqual(softenCommand(request, { ...active, host: '28.0.0' }), softenCommand(request, active))
  for (const radius of [4.5, 1.5]) {
    assert.deepEqual(softenCommand({ ...request, radius }, active), {
      _obj: 'gaussianBlur',
      radius: { _unit: 'pixelsUnit', _value: radius },
      _options: { dialogOptions: 'silent' },
    })
  }
})
test('reject missing or extra parameters, selection, lock, stale targets and unverified host versions', () => {
  for (const r of [
    { layer: 33 },
    { ...request, extra: 'x' },
    ...[-1, 0, 0.75, 6.5, NaN, Infinity, '1.5'].map((radius) => ({ ...request, radius })),
  ])
    assert.throws(() => softenCommand(r, active), /INVALID_ARGUMENT/)
  for (const state of [
    { active: 34 },
    { count: 2 },
    { safe: false },
    { selection: true },
    { host: '26.0.0' },
  ])
    assert.throws(
      () => softenCommand(request, { ...active, ...state }),
      /PROTECTED|UNSUPPORTED_HOST|STALE_BINDING/
    )
})
