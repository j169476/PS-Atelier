import assert from 'node:assert/strict'
import test from 'node:test'
import { strandGuide, strokeSeed } from '../core/drawing/guide.mjs'
import { guidePattern } from '../core/drawing/guide-pattern.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'
import { verifyGuidePair } from '../scripts/audit-guide.mjs'
import { guideCase, ribbonPose } from '../scripts/guide-case.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { buildGuideLoop } from '../scripts/guide-loop.mjs'

const path = (...points) => ({
  closed: false,
  points: points.map((anchor) => ({ kind: 'corner', anchor, incoming: anchor, outgoing: anchor })),
})
const widths = [
  [0, 8],
  [1, 4],
]
const near = (a, b, e = 0.001) => assert.ok(Math.abs(a - b) < e, a + ' != ' + b)
test('placements use arc length even on a non-uniform cubic and duplicate knots', () => {
  const part = path([1, 3], [1, 3], [21, 3])
  part.points[1].outgoing = [1.01, 3]
  part.points[2].incoming = [2, 3]
  const guide = strandGuide(part, widths)
  assert.deepEqual(
    guide.stations(5, 0.1, 0.9).map((v) => Math.round(v.x)),
    [3, 7, 11, 15, 19]
  )
  assert.deepEqual(guide.point(0.5, 1, 2), [11, 8])
  assert.deepEqual(guide.point(1, -1), [21, 1])
  part.points[2].anchor[0] = 100
  assert.equal(guide.length, 20)
})
test('a moving guide transports transverse detail with a continuous unit tangent', () => {
  const p = path([0, 0], [100, 100])
  p.points[0].outgoing = [55.228, 0]
  p.points[1].incoming = [100, 44.772]
  const guide = strandGuide(p, widths)
  near(guide.length, Math.PI * 50, 0.05)
  const stations = guide.stations(11)
  for (const [i, q] of stations.entries()) {
    near(Math.hypot(q.dx, q.dy), 1)
    const [x, y] = guide.point(q.t, -1)
    near(Math.hypot(x - q.x, y - q.y), q.width * 0.5)
    near((x - q.x) * q.dx + (y - q.y) * q.dy, 0)
    if (i) near(Math.hypot(q.x - stations[i - 1].x, q.y - stations[i - 1].y), 15.69, 0.06)
  }
})
test('degeneracy, reversal, invalid width keys and unbounded placement are rejected', () => {
  for (const p of [
    path([1, 1], [1, 1]),
    path([0, 0], [10, 0], [0, 0]),
    path([0, 0], [17000, 0]),
    { ...path([0, 0], [1, 0], [2, 2]), closed: true },
  ])
    assert.throws(() => strandGuide(p, widths))
  const line = path([0, 0], [10, 0])
  for (const w of [
    [
      [0, 0],
      [1, 0],
    ],
    [
      [0, -1],
      [1, 1],
    ],
    [
      [0, 3],
      [0.75, 3],
    ],
    [
      [0, 1],
      [0, 1],
      [1, 3],
    ],
  ])
    assert.throws(() => strandGuide(line, w))
  const g = strandGuide(line, widths)
  for (const f of [
    () => g.point(0.5, NaN),
    () => g.point(1.1),
    () => g.stations(4097),
    () => g.stations(4, 0.8, 0.7),
  ])
    assert.throws(f)
})
test('sub-stroke streams survive insertion, reordering and extra draws in a different channel', () => {
  const keys = { work: 'panel', object: 'strand', version: '2' }
  const collection = (names) =>
    Object.fromEntries(names.map((stroke) => [stroke, strokeSeed({ ...keys, stroke }, 'jitter')]))
  const a = collection(['edge', 'silk', 'tip'])
  const b = collection(['tip', 'new', 'silk', 'edge'])
  for (const name of Object.keys(a)) assert.equal(a[name], b[name])
  const key = { ...keys, stroke: 'tip' }
  assert.notEqual(strokeSeed(key, 'color'), a.tip)
  for (const k of Object.keys(key)) {
    assert.notEqual(strokeSeed({ ...key, [k]: key[k] + '2' }, 'jitter'), a.tip)
    assert.throws(() => strokeSeed({ ...key, [k]: '' }, 'jitter'))
  }
  assert.notEqual(
    strokeSeed({ ...key, work: 'ab', object: 'c' }, 'r'),
    strokeSeed({ ...key, work: 'a', object: 'bc' }, 'r')
  )
})
const red = Uint8Array.of(222, 10, 30, 255)
const band = {
  width: 12,
  height: 8,
  texture: { width: 1, height: 1, data: red },
  guide: strandGuide(path([2, 4], [10, 4]), [
    [0, 4],
    [1, 4],
  ]),
  repeat: 3,
}
const at = (p, x, y) => p.slice(4 * (y * 12 + x), 4 * (y * 12 + x + 1))
test('strip triangles share edges without gaps, overdraw or colour leakage at an occluder', () => {
  const mask = new Uint8Array(96)
  mask[40] = 255
  mask[41] = 128
  const bytes = guidePattern({ ...band, occluder: mask })
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 12; x++) {
      const expected = x >= 2 && x < 10 && y >= 2 && y < 6 ? red.slice() : new Uint8Array(4)
      if (x === 4 && y === 3) expected.fill(0)
      if (x === 5 && y === 3) expected[3] = 127
      assert.deepEqual(at(bytes, x, y), expected)
    }
})
test('tiny repeats average in premultiplied alpha and ignore fully transparent RGB', () => {
  const texture = { width: 2, height: 1, data: Uint8Array.of(...red, 0, 255, 0, 0) }
  const pixels = guidePattern({ ...band, texture, repeat: 40 })
  for (let x = 2; x < 10; x++) assert.deepEqual(at(pixels, x, 4), Uint8Array.of(222, 10, 30, 128))
  assert.deepEqual(pixels, guidePattern({ ...band, texture, repeat: 40, phase: -0.34 }))
})
test('phase, taper and one-sided placement control the texture independently', () => {
  const texture = { width: 2, height: 1, data: Uint8Array.of(...red, 0, 0, 255, 255) }
  const opts = {
    ...band,
    texture,
    repeat: 1,
    edges: [0, 1],
    guide: strandGuide(path([2, 4], [10, 4]), [
      [0, 6],
      [1, 0],
    ]),
  }
  const pixels = guidePattern(opts)
  assert.deepEqual(pixels, guidePattern({ ...opts, phase: 1 }))
  assert.notDeepEqual(pixels, guidePattern({ ...opts, phase: 0.5 }))
  assert.equal(at(pixels, 3, 3)[3], 0)
  assert.equal(at(pixels, 3, 5)[3], 255)
  assert.equal(at(pixels, 9, 5)[3], 0)
  for (const patch of [
    { height: 4096 },
    { repeat: 0 },
    { occluder: red },
    { edges: [1, -1] },
    { texture: { ...texture, width: 3 } },
  ])
    assert.throws(() => guidePattern({ ...opts, ...patch }))
})
function plane(left, ...values) {
  return {
    top: 0,
    left,
    imageData: {
      width: values.length,
      height: 1,
      data: Uint8Array.from(values.flatMap((r) => [r, 0, 0, r ? 255 : 0])),
    },
  }
}
const bounds = { left: 0, top: 0, right: 4, bottom: 1 }
test('a local redraw preserves the static backing and reapplies partially covering foreground', () => {
  const p = plane(1, 25, 70)
  p.imageData.data[7] = 128
  const base = new Uint8Array(8).fill(255)
  const result = renderGuideCrop([p], { ...bounds, left: 2 }, base)
  assert.deepEqual([...result], [162, 127, 127, 255, 255, 255, 255, 255])
  assert.ok(base.every((n) => n === 255))
  assert.throws(() => renderGuideCrop([p], bounds, base))
})
function pose(wind) {
  const ink = { name: 'strand', ink: { seed: 31 }, part: path([0, 0], [wind ? 2 : 1, 0]) }
  const layers = [wind ? plane(0, 0, 74, 26) : plane(0, 65, 82, 0), plane(1, 100)]
  const data = renderGuideCrop(layers, bounds)
  return {
    recipe: [ink, { name: 'front', part: path([0, 0], [0, 1]) }],
    audit: {
      width: 4,
      height: 1,
      psd: String(wind),
      groups: ['hair', 'bar'].map((name) => ({ name, hidden: false, count: 1 })),
      layers: [
        { name: 'strand', sha256: String(wind) },
        { name: 'front', sha256: 'stable' },
      ],
    },
    document: {
      imageData: { data },
      children: [{}, ...layers.map((l) => ({ children: [l] }))],
      imageResources: {
        savedPaths: [
          { name: 'front', paths: [1] },
          { name: 'strand', paths: [+wind] },
        ],
      },
    },
  }
}
test('pair audit uses both old and new alpha footprints and protects occluded pixels', () => {
  const a = pose(false),
    b = pose(true)
  const r = verifyGuidePair(a, b, 'hair')
  assert.equal(r.changed, 2)
  assert.equal(r.occluded, 1)
  assert.equal(r.protectedPaths, 1)
  assert.deepEqual(r.bounds, { ...bounds, right: 3 })
  for (const [i, reason] of [
    [0, /GUIDE_COMPOSITE/],
    [1, /GUIDE_SPILL/],
    [3, /GUIDE_SPILL/],
  ]) {
    const c = pose(true)
    c.document.imageData.data[4 * i] ^= 1
    assert.throws(() => verifyGuidePair(a, c, 'hair'), reason)
  }
})
test('a matching screenshot cannot conceal an independent layer, path, style or root change', () => {
  const a = pose(false)
  for (const mutate of [
    (b) => (b.audit.layers[1].sha256 = 'different'),
    (b) => b.recipe[0].ink.seed++,
    (b) => b.recipe[0].part.points[0].anchor[0]++,
    (b) => b.document.imageResources.savedPaths[0].paths[0]++,
    (b) => (b.audit.groups[0].hidden = true),
  ]) {
    const b = pose(true)
    mutate(b)
    assert.throws(() => verifyGuidePair(a, b, 'hair'))
  }
  assert.throws(() => verifyGuidePair(a, a, 'hair'))
})
test('neutral Live fixture moves its ornament, holds the fixed layers and closes the loop', () => {
  const a = compileStudy(guideCase(0)),
    b = compileStudy(guideCase(0.5))
  assert.deepEqual(a.planes.get(0), b.planes.get(0))
  assert.deepEqual(a.planes.get(4), b.planes.get(4))
  assert.notEqual(a.study.layers[2].digest, b.study.layers[2].digest)
  assert.notDeepEqual(a.planes.get(3), b.planes.get(3))
  const start = ribbonPose(0),
    end = ribbonPose(1)
  assert.deepEqual(start.layers, end.layers)
  assert.deepEqual(start.setting, end.setting)
})
test('the loop builder bounds frame count and decoded area before creating output', async () => {
  const a = pose(false),
    b = pose(true),
    report = verifyGuidePair(a, b, 'hair')
  a.document.children[1].name = 'hair'
  for (const count of [1, 3, 244])
    await assert.rejects(
      buildGuideLoop({ a, b, report }, null, { count, fps: 24, crop: bounds }),
      assert.AssertionError
    )
  const crop = { ...bounds, right: 2048, bottom: 2048 }
  await assert.rejects(
    buildGuideLoop({ a, b, report: { ...report, width: 2048, height: 2048 } }, null, {
      count: 96,
      fps: 24,
      crop,
    }),
    assert.AssertionError
  )
})
