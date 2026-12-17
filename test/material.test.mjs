import assert from 'node:assert/strict'
import test from 'node:test'
import { gradientPlane } from '../core/drawing/gradient.mjs'
import { materialCase } from '../scripts/material-case.mjs'
import { comparePlane, inspectComposite } from '../scripts/material-checks.mjs'

const first = [200, 0, 0, 0],
  last = [0, 100, 150, 255]
const sample = {
  width: 4,
  height: 1,
  from: [1.5, 0.5],
  to: [3.5, 0.5],
  stops: [
    [0, ...first],
    [1, ...last],
  ],
}

test('linear ramps use pixel centers, clamp, and interpolate straight alpha independently', () => {
  assert.deepEqual([...gradientPlane(sample)], [...first, ...first, 100, 50, 75, 128, ...last])
  const reversed = {
    ...sample,
    from: sample.to,
    to: sample.from,
    stops: [
      [0, ...first],
      [0.5, 30, 40, 50, 120],
      [1, ...last],
    ],
  }
  assert.deepEqual([...gradientPlane(reversed)], [...last, ...last, 30, 40, 50, 120, ...first])
})
test('radial ramps have equal intensity on all axes and clamp outside the circle', () => {
  const data = gradientPlane({
    ...sample,
    width: 5,
    height: 5,
    kind: 'radial',
    from: [2.5, 2.5],
    to: [2.5, 0.5],
  })
  const at = (i) => [...data.slice(i * 4, i * 4 + 4)]
  assert.deepEqual(at(12), first)
  for (const p of [0, 2, 10, 14, 22, 24]) assert.deepEqual(at(p), last)
  for (const p of [11, 13, 7, 17]) assert.deepEqual(at(p), [100, 50, 75, 128])
})
test('rejects malformed dimensions, ranges, coordinates and stops before allocating pixels', () => {
  for (const arg of [
    { width: 0 },
    { height: 2049 },
    { height: 1.1 },
    { kind: 'pattern' },
    { to: sample.from },
    { from: [NaN, 2] },
    { to: [0, 5000] },
    { stops: [[0, ...first]] },
    { stops: new Array(2) },
    {
      stops: [
        [0, ...first],
        [0, ...last],
        [1, ...last],
      ],
    },
    {
      stops: [
        [0, ...first],
        [1, 0, 0, 0, 256],
      ],
    },
    {
      stops: [
        [0, ...first],
        [0.999, ...last],
      ],
    },
    {
      stops: [
        [0, ...first],
        [1, ...new Array(4)],
      ],
    },
  ])
    assert.throws(() => gradientPlane({ ...sample, ...arg }), /INVALID_GRADIENT/)
})
test('PSD comparison respects cropped bounds, hidden colors and partial-alpha RGB', () => {
  const layer = {
    left: 1,
    top: 1,
    right: 3,
    bottom: 2,
    imageData: { width: 2, height: 1, data: [8, 2, 5, 0, 80, 30, 5, 1] },
  }
  const bytes = new Uint8Array(24)
  bytes.set([80, 30, 5, 1], 20)
  assert.deepEqual(comparePlane(layer, bytes, 3, 2), { covered: 1, partial: 1 })
  bytes[20]++
  assert.throws(() => comparePlane(layer, bytes, 3, 2), /Color mismatch/)
  bytes[3]++
  assert.throws(() => comparePlane(layer, bytes, 3, 2), /Coverage mismatch/)
})
test('mask comparison accounts for off-bounds default and rejects a one-level edit', () => {
  const mask = {
    left: 1,
    top: 0,
    right: 2,
    bottom: 1,
    imageData: { width: 1, height: 1, data: [74, 74, 74, 255] },
    defaultColor: 255,
  }
  assert.deepEqual(comparePlane(mask, [255, 74], 2, 1, true), { covered: 2, partial: 1 })
  assert.throws(() => comparePlane(mask, [255, 75], 2, 1, true), /Coverage mismatch/)
  assert.throws(() => comparePlane(mask, [0, 74], 2, 1, true), /Coverage mismatch/)
})
test('gray selection, cutout and mask are independent with no mask outside the ring', () => {
  const {
    selection,
    layers: [guard, ring, wash, film],
  } = materialCase()
  assert.ok(new Set(selection).size > 60)
  assert.equal(new Set([0, 255, 65280, 65535].map((i) => guard.rgba[i * 4])).size, 4)
  assert.ok(wash.clip && film.mask !== selection)
  for (let i = 0; i < selection.length; i++)
    if (!ring.rgba[i * 4 + 3] && film.mask[i]) assert.fail('leaking mask')
  assert.equal(film.mask.filter(Boolean).length, 7820)
})
test('detects single-pixel leaks, missing film and missing clipped wash', () => {
  const lab = materialCase()
  const [guard, ring, wash, film] = lab.layers
  const data = guard.rgba.slice()
  const mix = (bg, fg, a) => Math.round((fg * a + bg * (255 - a)) / 255)
  for (let i = 0; i < film.mask.length; i++) {
    const k = i * 4
    if (!ring.rgba[k + 3]) continue
    for (let c = 0; c < 3; c++) {
      const p = k + c
      const value = mix(ring.rgba[p], wash.rgba[p], wash.rgba[k + 3])
      data[p] = mix(value, film.rgba[p], (film.rgba[k + 3] * film.mask[i]) / 255)
    }
  }
  assert.deepEqual(inspectComposite(data, lab), {
    outside: 36568,
    hole: 2828,
    inside: 26140,
    masked: 7820,
    maxError: 0,
  })
  for (const i of [0, 256 * 128 + 128, 65535]) {
    data[4 * i] ^= 1
    assert.throws(() => inspectComposite(data, lab), /Protected pixel/)
    data[4 * i] ^= 1
  }
  assert.throws(() => inspectComposite(guard.rgba, lab), /Composite channel error/)
  const mask = film.mask.slice()
  film.mask.fill(0)
  assert.throws(() => inspectComposite(data, lab), /Composite channel error/)
  film.mask.set(mask)
  for (let p = 3; p < wash.rgba.length; p += 4) wash.rgba[p] = 0
  assert.throws(() => inspectComposite(data, lab), /Composite channel error/)
})
