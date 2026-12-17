import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import {
  select,
  warp,
  repair,
  sample,
  view,
  selectionSchema,
  warpSchema,
  repairSchema,
} from '../core/region.mjs'

function image(width, height, paint = (x, y) => [17 * x, 17 * y, x + y, 255]) {
  const data = new Uint8ClampedArray(4 * width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), 4 * (y * width + x))
  return { width, height, data }
}
const rect = (left, top, right, bottom) => ({ kind: 'rect', box: { left, top, right, bottom } })
function at({ width, data }, x, y) {
  const i = 4 * (width * y + x)
  return Array.from(data.subarray(i, i + 4))
}
function protectedPixels(base, result, mask) {
  assert.notEqual(result.data, base.data)
  assert.equal(result.data.length, base.data.length)
  for (let i = 0; i < mask.length; i++)
    if (!mask[i])
      assert.deepEqual(
        result.data.subarray(4 * i, 4 * i + 4),
        base.data.subarray(4 * i, 4 * i + 4),
        'pixel ' + i
      )
}

test('non-integral preview footprints tile the requested crop up to both exclusive edges', () => {
  const im = image(7, 5, (x, y) => [50 * x, 60 * y, 0, 255])
  const { box } = rect(1, 1, 6, 4)
  const result = view(im, box, 3)
  assert.deepEqual(
    result,
    image(3, 2, (x, y) => [70 + 80 * x, 80 + 80 * y, 0, 255])
  )
  assert.deepEqual(
    view(im, box, 300),
    image(5, 3, (x, y) => [50 + 50 * x, 60 + 60 * y, 0, 255])
  )
  for (const edge of [1, 2, 3, 4, 5, 6]) {
    const { width, height } = view(im, box, edge)
    const sx = (box.right - box.left) / width,
      sy = (box.bottom - box.top) / height
    assert.equal(box.left + width * sx, box.right)
    assert.equal(box.top + height * sy, box.bottom)
    for (let x = 0; x < width; x++)
      for (let y = 0; y < height; y++) {
        const u = box.left + (x + 0.5) * sx,
          v = box.top + (y + 0.5) * sy
        assert.equal(Math.floor((u - box.left) / sx), x)
        assert.equal(Math.floor((v - box.top) / sy), y)
      }
  }
})

test('crop and clipped square samples ignore hidden RGB and average by alpha', () => {
  const im = image(
    3,
    1,
    (x) =>
      [
        [255, 0, 0, 0],
        [0, 255, 0, 255],
        [0, 0, 255, 128],
      ][x]
  )
  assert.deepEqual(sample(im, [0, 0]), [0, 0, 0, 0])
  assert.deepEqual(sample(im, [0, 0], 1), [0, 255, 0, 128])
  assert.deepEqual(sample(im, [2, 0], 1), [0, 170, 85, 192])
  assert.deepEqual(sample(im, [1, 0], 10), [0, 170, 85, 128])
  assert.deepEqual(at(view(im, rect(0, 0, 3, 1).box, 1), 0, 0), [0, 170, 85, 128])
  assert.deepEqual(at(im, 0, 0), [255, 0, 0, 0])
  assert.deepEqual(at(view(im, rect(0, 0, 1, 1).box), 0, 0), [0, 0, 0, 0])
  assert.throws(() => sample(im, [3, 0]))
  assert.throws(() => sample(im, [0.5, 0]))
  assert.throws(() => view(im, rect(0, 0, 4, 1).box))
  assert.throws(() => view(im, rect(1, 0, 1, 1).box))
  assert.throws(() => view(im, rect(0, 0, 3, 1).box, 0))
})

test('polygon even-odd scan clips at the document and preserves half-pixel diagonals', () => {
  const im = image(3, 3)
  const points = [
    [0, 0],
    [3, 0],
    [0, 3],
  ]
  const triangle = select(im, { kind: 'polygon', points })
  assert.deepEqual([...triangle], [255, 255, 128, 255, 128, 0, 128, 0, 0])
  assert.deepEqual(select(im, { kind: 'polygon', points: points.toReversed() }), triangle)
  assert.deepEqual(
    select(im, {
      kind: 'polygon',
      points: [
        [-1, -1],
        [2, -1],
        [2, 4],
        [-1, 4],
      ],
    }),
    select(im, rect(0, 0, 2, 3))
  )
  const fractional = select(im, {
    kind: 'polygon',
    points: [
      [0.75, 0],
      [2.25, 0],
      [2.25, 1],
      [0.75, 1],
    ],
  })
  assert.deepEqual([...fractional], [64, 255, 64, 0, 0, 0, 0, 0, 0])
  const crossed = select(image(2, 2), {
    kind: 'polygon',
    points: [
      [0, 0],
      [2, 2],
      [0, 2],
      [2, 0],
    ],
  })
  assert.deepEqual([...crossed], [128, 128, 128, 128])
})

test('absolute Bézier handles close the final arc and preserve straight corner geometry', () => {
  const im = image(12, 10)
  const corners = [
    [1, 2],
    [11, 2],
    [11, 9],
    [1, 9],
  ]
  assert.deepEqual(
    select(im, { kind: 'bezier', knots: corners.map((p) => [p, p, p]) }),
    select(im, rect(1, 2, 11, 9))
  )
  const lens = select(im, {
    kind: 'bezier',
    knots: [
      [
        [1, 10],
        [1, 5],
        [1, 0],
      ],
      [
        [11, 0],
        [11, 5],
        [11, 10],
      ],
    ],
  })
  assert.equal(lens[5 * 12 + 6], 255)
  assert.equal(lens[6], 0)
  assert.equal(lens[5 * 12], 0)
  assert.ok(lens.some((v) => v > 0 && v < 255))
  for (let i = 0; i < lens.length; i++) assert.equal(lens[i], lens[lens.length - 1 - i])
  const ellipse = select(im, { ...rect(1, 1, 11, 9), kind: 'ellipse' })
  const area = ellipse.reduce((a, b) => a + b) / 255
  assert.ok(Math.abs(area - Math.PI * 20) < 0.1)
  for (let i = 0; i < ellipse.length; i++) assert.equal(ellipse[i], ellipse[ellipse.length - 1 - i])
})

test('raw and run-length masks honor crop stride and reject underflow, overflow and missing bounds', () => {
  const im = image(5, 3),
    box = rect(1, 1, 4, 3).box
  const gray = select(im, { kind: 'gray', box, values: [50, 128, 128, 128, 0, 255] })
  assert.deepEqual([...gray], [0, 0, 0, 0, 0, 0, 50, 128, 128, 0, 0, 128, 0, 255, 0])
  assert.deepEqual(
    select(im, {
      kind: 'rle',
      box,
      runs: [
        [1, 50],
        [3, 128],
        [1, 0],
        [1, 255],
      ],
    }),
    gray
  )
  for (const count of [5, 7]) {
    assert.throws(() => select(im, { kind: 'rle', box, runs: [[count, 255]] }))
    assert.throws(() => select(im, { kind: 'gray', box, values: Array(count).fill(255) }))
  }
  assert.throws(() => select(im, { kind: 'gray', values: [1] }))
  assert.throws(() => select(im, rect(0, 0, 6, 3)))
})

test('alpha and color masks differentiate invisible, translucent and out-of-range pixels', () => {
  const im = image(
    4,
    1,
    (x) =>
      [
        [10, 20, 30, 0],
        [10, 20, 30, 64],
        [13, 24, 30, 255],
        [20, 20, 30, 255],
      ][x]
  )
  const color = { kind: 'color', rgb: [10, 20, 30], tolerance: 2, softness: 6 }
  assert.deepEqual([...select(im, { kind: 'alpha' })], [0, 64, 255, 255])
  assert.deepEqual([...select(im, color)], [0, 255, 128, 0])
  const selection = {
    ...color,
    combine: [
      { op: 'intersect', selection: { kind: 'alpha' } },
      { op: 'add', selection: rect(3, 0, 4, 1) },
      { op: 'cut', selection: { kind: 'gray', box: rect(2, 0, 4, 1).box, values: [128, 64] } },
    ],
  }
  assert.deepEqual([...select(im, selection)], [0, 64, 64, 191])
  assert.deepEqual([...select(im, { ...selection, inverse: true })], [255, 191, 191, 64])
})

test('grayscale morphology and tent feather agree with direct clipped neighborhood calculations', () => {
  for (const [width, height] of [
    [1, 5],
    [7, 1],
    [7, 9],
  ]) {
    const im = image(width, height)
    const values = Array.from({ length: width * height }, (_, k) => (k * 157 + 53) % 256)
    const spec = { kind: 'gray', box: rect(0, 0, width, height).box, values }
    for (const r of [1, 3, 10])
      for (const op of ['expand', 'shrink', 'feather']) {
        const out = select(im, { ...spec, [op]: r })
        for (let i = 0; i < values.length; i++) {
          let total = 0,
            sum = 0,
            min = 255,
            max = 0
          for (let j = 0; j < values.length; j++) {
            const dx = Math.abs((i % width) - (j % width)),
              dy = Math.abs(Math.floor(i / width) - Math.floor(j / width))
            if (dx > r || dy > r) continue
            const w = (r + 1 - dx) * (r + 1 - dy)
            total += w
            sum += w * values[j]
            min = Math.min(min, values[j])
            max = Math.max(max, values[j])
          }
          const expected = op === 'expand' ? max : op === 'shrink' ? min : Math.round(sum / total)
          assert.equal(out[i], expected, op + ' pixel ' + i)
        }
      }
  }
  const im = image(5, 5),
    square = rect(2, 2, 3, 3)
  assert.deepEqual(select(im, { ...square, expand: 1, shrink: 1 }), select(im, square))
  const feather = select(im, { ...square, feather: 0.5 })
  assert.equal(feather[12], 92)
  assert.equal(feather[13], 31)
  assert.equal(feather[14], 0)
  const exactHalf = select(image(3, 3), {
    kind: 'gray',
    box: rect(0, 0, 3, 3).box,
    values: [197, 196, 105, 94, 142, 252, 177, 180, 132],
    feather: 1,
  })
  assert.equal(exactHalf[5], 179)
})

const quad = [
  [0, 0],
  [9, 0],
  [9, 9],
  [0, 9],
]
const grid = {
  kind: 'grid',
  rows: 3,
  cols: 3,
  points: Array.from({ length: 9 }, (_, i) => [4.5 * (i % 3), 4.5 * Math.floor(i / 3)]),
}

test('identity and four quarter-turns preserve byte values, including protected hidden colors', () => {
  const im = image(9, 9, (x, y) => [x * 15, y * 15, x + y, (x * 9 + y) * 3])
  const hidden = image(9, 9, (x, y) => [x * 15, y * 15, x + y, 0])
  for (const spec of [
    { kind: 'affine' },
    { kind: 'perspective', from: quad, to: quad },
    grid,
    { kind: 'push', pins: [{ from: [2, 2], to: [2, 2], radius: 2 }] },
  ]) {
    const out = warp(im, spec)
    assert.deepEqual(out, im)
    assert.deepEqual(warp(hidden, spec), hidden)
    assert.notEqual(out.data, im.data)
  }
  const rotated = warp(im, { kind: 'affine', rotate: 90 })
  assert.deepEqual(at(rotated, 8, 1), at(im, 1, 0))
  assert.deepEqual(at(rotated, 0, 8), at(im, 8, 8))
  let repeat = rotated
  for (let i = 1; i < 4; i++) repeat = warp(repeat, { kind: 'affine', rotate: 90 })
  assert.deepEqual(repeat, im)
})

test('pivoted nonuniform reflection and rotation precede translation, and off-canvas samples clear', () => {
  const im = image(9, 9)
  const out = warp(im, { kind: 'affine', scale: [-2, 1], pivot: [3.5, 2.5], rotate: 90, shift: [2, 1] })
  assert.deepEqual(at(out, 5, 3), at(im, 3, 2))
  assert.deepEqual(at(out, 4, 1), at(im, 4, 3))
  assert.deepEqual(at(out, 8, 3), [0, 0, 0, 0])
  const move = ([x, y]) => [x + 2, y - 3]
  const shifted = warp(im, { kind: 'affine', shift: [2, -3] })
  assert.deepEqual(shifted, warp(im, { kind: 'perspective', from: quad, to: quad.map(move) }))
  assert.deepEqual(shifted, warp(im, { ...grid, points: grid.points.map(move) }))
  assert.deepEqual(at(shifted, 8, 5), at(im, 6, 8))
  assert.deepEqual(at(shifted, 8, 6), [0, 0, 0, 0])
})

test('resampling blocks color fringes at transparent boundaries and filters affine minification', () => {
  const im = image(5, 1, (x) => (x === 2 ? [0, 255, 0, 255] : [255, 0, 255, 0]))
  for (const sampling of ['bilinear', 'bicubic']) {
    const out = warp(im, { kind: 'affine', shift: [0.5, 0], sampling })
    const alpha = sampling === 'bilinear' ? 128 : 143
    assert.deepEqual(at(out, 2, 0), [0, 255, 0, alpha])
    assert.deepEqual(at(out, 3, 0), [0, 255, 0, alpha])
    assert.deepEqual(at(out, 1, 0), [0, 0, 0, 0])
    const pattern = image(8, 8, (x, y) => [((x + y) % 2) * 255, (x % 2) * 255, (y % 2) * 255, 255])
    const small = warp(pattern, { kind: 'affine', pivot: [0, 0], scale: [0.25, 0.25], sampling })
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 2; x++) assert.deepEqual(at(small, x, y), [128, 128, 128, 255])
    assert.deepEqual(at(small, 2, 0), [0, 0, 0, 0])
  }
})

test('perspective maps diagonals to their true projective intersection and detects a projective horizon', () => {
  const im = image(9, 9)
  const from = [
    [0.5, 0.5],
    [8.5, 0.5],
    [8.5, 8.5],
    [0.5, 8.5],
  ]
  const to = [
    [2.5, 0.5],
    [6.5, 0.5],
    [8.5, 6.5],
    [0.5, 6.5],
  ]
  const out = warp(im, { kind: 'perspective', from, to })
  for (let i = 0; i < 4; i++)
    assert.deepEqual(at(out, ...to[i].map(Math.floor)), at(im, ...from[i].map(Math.floor)))
  assert.deepEqual(at(out, 4, 2), at(im, 4, 4))
  const distant = warp(im, {
    kind: 'perspective',
    from,
    to: [
      [4, 4],
      [5, 4],
      [9, 6],
      [0, 6],
    ],
  })
  assert.deepEqual(at(distant, 4, 0), [0, 0, 0, 0])
  assert.throws(
    () => warp(im, { kind: 'perspective', from, to: [to[0], to[2], to[1], to[3]] }),
    /INVALID_QUAD/
  )
})

test('a deformed mesh has a common seam at each shared node without alpha loss or double application', () => {
  const im = image(9, 9)
  for (const sampling of ['bilinear', 'bicubic']) {
    const spec = { ...grid, sampling, points: grid.points.with(4, [5.5, 3.5]) }
    const out = warp(im, spec)
    assert.deepEqual(at(out, 5, 3), at(im, 4, 4))
    const translucent = image(9, 9, () => [195, 130, 65, 128])
    assert.deepEqual(warp(translucent, spec), translucent)
    for (let i = 3; i < out.data.length; i += 4) assert.equal(out.data[i], 255, 'alpha ' + i)
    const mask = new Uint8Array(81).fill(128)
    const partial = warp(im, spec, mask)
    assert.deepEqual(at(partial, 5, 3), [76, 60, 8, 255])
    assert.deepEqual(out, warp(im, spec))
  }
  assert.throws(() => warp(im, { ...grid, rows: 2 }), /INVALID_GRID/)
  assert.throws(() => warp(im, { ...grid, points: grid.points.with(4, [10, 3]) }), /INVALID_QUAD/)
  assert.throws(() => warp(im, { ...grid, points: grid.points.with(0, [10, 6]) }), /INVALID_GRID/)
})

test('local pushes reach designated centers and leave fixed, outside-radius and masked bytes unchanged', () => {
  const im = image(13, 9, (x, y) => [x * 14, y * 15, x + y, (x + y) % 7 === 0 ? 0 : 190])
  const pins = [
    { from: [2.5, 3.5], to: [4.5, 3.5], radius: 4 },
    { from: [9.5, 3.5], to: [7.5, 3.5], radius: 4 },
  ]
  const spec = {
    kind: 'push',
    pins,
    fixed: [
      [3.5, 4.5],
      [6, 5],
    ],
  }
  const out = warp(im, spec)
  for (const pin of pins)
    assert.deepEqual(at(out, ...pin.to.map(Math.floor)), at(im, ...pin.from.map(Math.floor)))
  for (const p of spec.fixed) assert.deepEqual(at(out, ...p.map(Math.floor)), at(im, ...p.map(Math.floor)))
  for (let y = 0; y < im.height; y++)
    for (let x = 0; x < im.width; x++) {
      if (pins.every((p) => Math.hypot(p.to[0] - x - 0.5, p.to[1] - y - 0.5) >= p.radius))
        assert.deepEqual(at(out, x, y), at(im, x, y))
    }
  const mask = select(im, rect(2, 2, 7, 8))
  for (const op of [
    spec,
    { kind: 'affine', shift: [1, 0] },
    { ...grid, points: grid.points.with(4, [5.5, 3.5]) },
    { kind: 'perspective', from: quad, to: quad.map(([x, y]) => [x + 2, y]) },
  ]) {
    const limited = warp(im, op, mask)
    protectedPixels(im, limited, mask)
    assert.notDeepEqual(limited, im)
  }
  assert.throws(() => warp(im, { ...spec, pins: [...pins, pins[0]] }), /INVALID_PIN/)
  assert.throws(() => warp(im, { ...spec, fixed: [[4.5, 3.5]] }), /INVALID_PIN/)
  assert.throws(() => warp(im, { ...spec, fixed: [[13, 0]] }), /INVALID_PIN/)
  assert.throws(() => warp(im, { ...spec, pins: [{ ...pins[0], to: [-1, 2] }] }), /INVALID_PIN/)
})

test('cloning from an overlapping source uses its frozen bytes and honors mask holes', () => {
  const im = image(12, 8)
  const mask = select(im, { ...rect(3, 1, 12, 8), combine: [{ op: 'cut', selection: rect(5, 2, 7, 5) }] })
  const out = repair(im, im, { kind: 'clone', shift: [3, 1] }, mask)
  protectedPixels(im, out, mask)
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      const x = i % 12,
        y = Math.floor(i / 12)
      assert.deepEqual(at(out, x, y), at(im, x - 3, y - 1))
    }
  assert.deepEqual(im, image(12, 8))
  assert.throws(() => repair(im, im, { kind: 'clone', shift: [3.01, 1] }, mask), /SOURCE_OUT_OF_BOUNDS/)
  assert.deepEqual(im, image(12, 8))
})

test('cloning restores a known textured defect while retaining an occluder and the original source', () => {
  const texture = (x, y) => [(7 * x + 97 * y) % 241, (x ^ y) * 7, (x * y) % 239, 255]
  const pristine = image(23, 13, texture)
  const source = image(23, 13, (x, y) => texture(x + 4, y + 1))
  const mask = select(pristine, {
    kind: 'polygon',
    points: [
      [7, 4],
      [17, 4],
      [17, 10],
      [10, 10],
      [10, 7],
      [7, 7],
    ],
    combine: [{ op: 'cut', selection: rect(12, 4, 14, 10) }],
  })
  const damaged = image(23, 13, (x, y) => (mask[y * 23 + x] ? [0, 0, 0, 255] : texture(x, y)))
  const out = repair(damaged, source, { kind: 'clone', shift: [4, 1] }, mask)
  assert.deepEqual(out, pristine)
  assert.notDeepEqual(damaged, pristine)
  assert.deepEqual(
    source,
    image(23, 13, (x, y) => texture(x + 4, y + 1))
  )
  protectedPixels(damaged, out, mask)
})

test('healing fits separate boundary gradients to preserve donor texture across two differently lit holes', () => {
  const texture = (x, y) => [
    60 + ((x * 11 + y * 19) % 73),
    70 + ((x * y) % 61),
    100 + (((x ^ y) * 7) % 53),
    255,
  ]
  const source = image(30, 16, (x, y) => texture(x + 2, y - 1))
  function scene(x, y) {
    const [r, g, b] = texture(x, y)
    return x < 15
      ? [r + 12 + x + y, g - 18 + 2 * x, b + 2 * y - x, 255]
      : [r - 10 - y, g + x - 2 * y, b - 34 + x, 255]
  }
  const pristine = image(30, 16, scene)
  const mask = select(pristine, {
    ...rect(4, 3, 11, 11),
    combine: [{ op: 'add', selection: rect(17, 5, 27, 12) }],
  })
  const damaged = image(30, 16, (x, y) => (mask[30 * y + x] ? [250, 20, 30, 255] : scene(x, y)))
  assert.notDeepEqual(repair(damaged, source, { kind: 'clone', shift: [2, -1] }, mask), pristine)
  const result = repair(damaged, source, { kind: 'heal', shift: [2, -1] }, mask)
  assert.deepEqual(result, pristine)
  protectedPixels(damaged, result, mask)
})

test('clone, patch, mix and fractional source positions have different premultiplied behavior', () => {
  const base = image(3, 1, () => [0, 0, 255, 255])
  const source = image(
    3,
    1,
    (x) =>
      [
        [0, 255, 0, 0],
        [255, 0, 0, 128],
        [0, 255, 0, 0],
      ][x]
  )
  const full = new Uint8Array([255, 255, 255])
  const clone = repair(base, source, { kind: 'clone', shift: [0, 0] }, full)
  assert.deepEqual(at(clone, 0, 0), [0, 0, 0, 0])
  assert.deepEqual(at(clone, 1, 0), [255, 0, 0, 128])
  const patch = repair(base, source, { kind: 'patch', shift: [0, 0] }, full)
  assert.deepEqual(at(patch, 0, 0), at(base, 0, 0))
  assert.deepEqual(at(patch, 1, 0), [128, 0, 127, 255])
  assert.deepEqual(repair(base, source, { kind: 'heal', shift: [0, 0] }, full), patch)
  const mix = repair(base, source, { kind: 'mix' }, full)
  assert.deepEqual(at(mix, 1, 0), [85, 0, 170, 192])
  assert.deepEqual(repair(base, source, { kind: 'mix', strength: 0 }, full), base)
  const edge = repair(base, source, { kind: 'clone', shift: [0.5, 0] }, new Uint8Array([0, 255, 255]))
  assert.deepEqual(at(edge, 2, 0), [255, 0, 0, 64])
})

test('directional smudge clips cleanly to the canvas and averages visible coverage along the path', () => {
  const im = image(5, 1, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 255, 0, 0]))
  const out = repair(im, im, { kind: 'smudge', shift: [2, 0] }, new Uint8Array([255, 255, 255, 255, 0]))
  assert.deepEqual(at(out, 0, 0), [255, 0, 0, 255])
  assert.deepEqual(at(out, 1, 0), [255, 0, 0, 128])
  assert.deepEqual(at(out, 2, 0), [255, 0, 0, 85])
  assert.deepEqual(at(out, 3, 0), [0, 0, 0, 0])
  assert.deepEqual(at(out, 4, 0), [0, 255, 0, 0])
})

test('rolling blur matches direct clipped premultiplied samples, including one-column and oversized radii', () => {
  for (const [width, height, radius] of [
    [1, 8, 1],
    [9, 1, 4],
    [11, 7, 2],
    [11, 7, 128],
  ]) {
    const im = image(width, height, (x, y) => [x * 20, 255 - y * 30, x * y, (x * 13 + y * 91) % 256])
    const mask = new Uint8Array(width * height).fill(255)
    const out = repair(im, im, { kind: 'blur', radius }, mask)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) assert.deepEqual(at(out, x, y), sample(im, [x, y], radius))
  }
})

test('tone, unsharp and all other repair modes respect zero mask pixels even when they have hidden channels', () => {
  const im = image(5, 5, (x, y) => (x === 0 ? [1, 2, 3, 0] : [x === 2 && y === 2 ? 120 : 60, 80, 25, 128]))
  const mask = select(im, rect(2, 2, 3, 3))
  for (const [kind, r] of [
    ['dodge', 240],
    ['burn', 60],
    ['sharpen', 173],
  ]) {
    const spec = kind === 'sharpen' ? { kind, radius: 1 } : { kind }
    assert.deepEqual(at(repair(im, im, spec, mask), 2, 2), [
      r,
      kind === 'dodge' ? 160 : kind === 'burn' ? 40 : 80,
      kind === 'dodge' ? 50 : kind === 'burn' ? 13 : 25,
      128,
    ])
  }
  for (const kind of ['clone', 'heal', 'patch', 'mix', 'smudge', 'blur', 'sharpen', 'dodge', 'burn']) {
    const spec = ['blur', 'sharpen', 'dodge', 'burn'].includes(kind) ? { kind } : { kind, shift: [1, 0] }
    protectedPixels(im, repair(im, im, spec, mask), mask)
  }
})

test('strict JSON schemas, dimensions and work budgets reject malformed input', () => {
  const im = image(2, 2)
  for (const schema of [selectionSchema, repairSchema, warpSchema])
    assert.ok(z.toJSONSchema(schema, { reused: 'ref' }).oneOf)
  assert.ok(!warpSchema.safeParse({ kind: 'affine', scale: [0, 1] }).success)
  assert.ok(
    !selectionSchema.safeParse({
      ...rect(0, 0, 2, 2),
      combine: [{ op: 'cut', selection: { kind: 'alpha', combine: [] } }],
    }).success
  )
  assert.ok(!repairSchema.safeParse({ kind: 'dodge', shift: [0, 0] }).success)
  assert.ok(!repairSchema.safeParse({ kind: 'clone', shift: [0, 0], strength: 1.5 }).success)
  assert.throws(() => warp({ ...im, data: new Uint8Array(15) }, { kind: 'affine' }))
  assert.throws(() => warp(im, { kind: 'affine' }, new Uint8Array(5)))
  assert.throws(() => select({ ...im, width: 8193, height: 8192 }, { kind: 'alpha' }), /LIMIT_EXCEEDED/)
  assert.throws(() => repair(im, im, { kind: 'blur' }))
  assert.throws(() => repair(im, image(1, 4), { kind: 'blur' }, new Uint8Array(4)))
})
