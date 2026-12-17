import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { pathGeometry } from '../core/drawing/path.mjs'
import { corner, openCurve, rect, pathCase } from '../scripts/path-case.mjs'
import { layout } from '../core/batch.mjs'

const geo = pathGeometry()
const adapter = await readFile('apps/uxp/paths.js', 'utf8')
const paint = await readFile('apps/uxp/paint.js', 'utf8')
const [layer, shape] = pathCase(true)
const identity = [1, 0, 0, 1, 0, 0]
const plane = runInNewContext(paint + '\npreparePlane', { geometry: geo, layout })
const close = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-8)

test('affine maps every anchor and both handles, including a reflected local frame', () => {
  for (const matrix of [identity, shape.matrix, [-2, 0.2, 0.5, 1.3, 51, -8]]) {
    const snapshot = structuredClone(shape)
    const { parts, toLocal } = geo.transform(shape.subpaths, matrix)
    for (const [i, s] of parts.entries())
      for (const [j, p] of s.points.entries()) {
        const source = shape.subpaths[i].points[j]
        for (const key of ['incoming', 'anchor', 'outgoing'])
          assert.ok(close(geo.mapPoint(toLocal, p[key]), source[key] ?? source.anchor))
      }
    assert.deepEqual(shape, snapshot)
  }
  const plan = geo.compile(shape)
  assert.deepEqual(plan.parts[0].points[0].anchor, [336, 372])
  assert.ok(plan.area.maxRoundingPx > 0 && plan.area.maxRoundingPx <= 1 / 32768)
})

test('open S curve, corner, short and zero-length segments, cusp, reversal and crossing have bounded separate lines', () => {
  const poly = (points) => ({ closed: false, points })
  const a = corner(20, 20),
    b = corner(40, 40)
  const lines = geo.flatten(
    geo.transform([
      openCurve,
      poly([a, b, corner(60, 40)]),
      poly([a, a, corner(20 + 1e-10, 20)]),
      poly([
        { ...a, incoming: a.anchor, outgoing: [95, 20] },
        { ...a, incoming: [-55, 20], outgoing: a.anchor },
      ]),
      poly([a, b, corner(20, 40), corner(40, 20)]),
    ]).parts
  )
  assert.equal(lines.length, 5)
  assert.ok(lines[0].length > 8 && lines[0].length < 300)
  assert.deepEqual(lines[0][0], [40, 208])
  assert.deepEqual(lines[0].at(-1), [220, 64])
  assert.deepEqual(lines[1], [
    [20, 20],
    [40, 40],
    [60, 40],
  ])
  assert.equal(lines[2].length, 3)
  assert.ok(lines[3].some((p) => p[0] > 40) && lines[3].some((p) => p[0] < 0))
  assert.equal(lines[4].length, 4)
  assert.ok(lines.flat(2).every(Number.isFinite))
  assert.throws(() => geo.flatten(geo.transform([openCurve]).parts, 0))
})
test('parity keeps two windows open and a nested island opaque after reflection', () => {
  const sample = (p, x, y) => {
    const b = p.area.bounds
    return p.mask[(y - b.top) * (b.right - b.left) + x - b.left]
  }
  const oval = geo.compile(shape),
    island = geo.compile(pathCase(false)[1])
  assert.deepEqual(
    [
      [300, 420],
      [284, 408],
      [316, 432],
      [222, 350],
    ].map(([x, y]) => sample(oval, x, y)),
    [1, 0, 0, 0]
  )
  assert.deepEqual(
    [457, 468, 501, 539, 546].map((x) => sample(island, x, 390)),
    [1, 0, 1, 0, 1]
  )
  assert.equal(island.area.pixels, 96 * 80)
  assert.equal(island.area.retainedPaths, 0)
  assert.equal(island.area.pixelCount, 'upperBound')
})
test('both sides refuse disabled paths, open fills, invalid, collapsed, mixed and unbounded geometry', () => {
  assert.equal(layout([layer, shape]), null)
  assert.throws(() => plane([layer, shape]), /PROTECTED/)
  const change = (fn) => {
    const s = structuredClone(shape.subpaths)
    fn(s[0].points[0])
    return s
  }
  for (const extra of [
    { op: 'path.delete' },
    { target: 'existing' },
    { keep: 1 },
    { pathId: 4 },
    { rgb: [0, 0, -1] },
    { subpaths: [openCurve] },
    { subpaths: [] },
    { subpaths: Array(9).fill(rect(1, 1, 8, 8)) },
    { subpaths: [{ closed: true, points: Array(49).fill(corner(1, 2)) }] },
    { subpaths: change((p) => (p.anchor[0] = NaN)) },
    { subpaths: change((p) => (p.incoming = p.outgoing)) },
    { subpaths: change((p) => (p.incoming[1] += 1)) },
    { subpaths: change((p) => delete p.incoming) },
    { subpaths: change((p) => (p.unknown = true)) },
    { subpaths: change((p) => (p.outgoing[0] = 1e9)) },
    { matrix: [1, 1, 2, 2, 0, 0] },
    { matrix: [1, 0, 0, 1, Infinity, 0] },
    { matrix: undefined },
    { matrix: identity },
    { matrix: identity, subpaths: [rect(0, 0, 257, 256)] },
    { matrix: identity, subpaths: [rect(0, 0, 1, 1)] },
    { matrix: identity, subpaths: [rect(0, 0, 0, 4)] },
  ]) {
    const ops = [layer, { ...shape, ...extra }]
    assert.equal(layout(ops, geo.compile), null)
    assert.throws(() => plane(ops, true), /PROTECTED/)
  }
  assert.equal(layout([layer, shape, shape], geo.compile), null)
  assert.equal(plane([layer, shape], true).pixels, 25200)
})

function host() {
  const paths = [],
    removed = []
  const doc = { id: 10, pathItems: paths }
  const app = {
    PathPointInfo: class {},
    SubPathInfo: class {},
    SolidColor: class {
      rgb = {}
    },
  }
  const constants = {
    ShapeOperation: { SHAPEXOR: 'xor' },
    PointKind: { SMOOTHPOINT: 'smoothPoint', CORNERPOINT: 'cornerPoint' },
    ColorBlendMode: { NORMAL: 'normal' },
  }
  const adapterApi = runInNewContext(adapter + '\n;({usePaths,verifyPathPixels})', {
    require: () => ({ app, constants }),
  })
  let mutation = () => {},
    active = 10
  const make = (id, name, subPathItems = []) => ({
    docId: 10,
    id,
    name,
    kind: 'normalPath',
    subPathItems,
    fillPath: async () => mutation(paths),
    async remove() {
      removed.push(id)
      paths.splice(paths.indexOf(this), 1)
    },
  })
  paths.push(make(1, 'existing'))
  paths.add = (name, items) => {
    paths.push(
      make(
        2,
        name,
        items.map((s) => ({ operation: s.operation, closed: s.closed, pathPoints: s.entireSubPath }))
      )
    )
    return paths[0] // a stale add result must never be used for delete
  }
  const run = () => adapterApi.usePaths(doc, () => assert.equal(active, doc.id))
  return {
    paths,
    removed,
    run,
    verify: adapterApi.verifyPathPixels,
    mutate: (fn) => (mutation = fn),
    switch: () => (active = 11),
  }
}
test('bind by document and new path ID, refuse collisions and never use the add return as a delete target', async () => {
  const h = host()
  const { parts } = geo.compile(shape)
  await assert.rejects(h.run().draw('existing', parts, false, shape.rgb), /PROTECTED/)
  const t = h.run()
  await t.draw('temporary', parts, false, shape.rgb)
  assert.deepEqual(h.removed, [2])
  assert.equal(h.paths[0].name, 'existing')
  await assert.rejects(t.draw('again', parts, false, shape.rgb))
  await h.run().draw('retained', parts, true, shape.rgb)
  assert.deepEqual(h.removed, [2])
  assert.equal(h.paths.length, 2)
  assert.deepEqual(
    Array.from(h.paths[1].subPathItems[0].pathPoints[0].leftDirection),
    parts[0].points[0].outgoing
  )
})
test('stop before cleanup on changed path identity, control point, document, or unrelated path', async () => {
  for (const mutate of [
    (h) => h.switch(),
    (h) => h.paths[1].docId++,
    (h) => h.paths[1].id++,
    (h) => (h.paths[0].name = 'edited'),
    (h) => (h.paths[1].name = 'same ID, different name'),
    (h) => h.paths[1].subPathItems[0].pathPoints[0].anchor[0]++,
    (h) => h.paths[1].subPathItems[0].pathPoints[0].leftDirection[0]++,
    (h) => h.paths[1].subPathItems[0].pathPoints[0].rightDirection[0]++,
    (h) => h.paths.push({ ...h.paths[1] }),
  ]) {
    const h = host()
    h.mutate(() => mutate(h))
    await assert.rejects(h.run().draw('tmp', geo.compile(shape).parts, false, shape.rgb))
    assert.deepEqual(h.removed, [])
  }
})
test('readback rejects a filled hole, missing interior, wrong pigment and even one changed exterior pixel', () => {
  const { verify } = host()
  const p = plane(pathCase(false), true),
    b = p.bounds
  const raw = Buffer.alloc(p.mask.length * 4),
    before = Buffer.alloc(4194304, 255),
    actual = Buffer.from(before)
  let n = 0
  for (let i = 0; i < p.mask.length; i++)
    if (p.mask[i] === 1) {
      raw.set([...p.rgb, 255], i * 4)
      actual.set([...p.rgb, 255], 4 * ((b.top + Math.floor(i / 96)) * 1024 + b.left + (i % 96)))
      n++
    }
  assert.equal(verify(p, raw, b, before, actual), n)
  for (const [source, index] of [
    [raw, p.mask.indexOf(0) * 4 + 3],
    [raw, p.mask.indexOf(1) * 4 + 3],
    [raw, p.mask.indexOf(1) * 4],
    [actual, 0],
  ]) {
    source[index] ^= 255
    assert.throws(() => verify(p, raw, b, before, actual), /PROTECTED/)
    source[index] ^= 255
  }
})
