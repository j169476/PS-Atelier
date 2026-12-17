import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import clipper from 'clipper-lib'
import { pathGeometry } from '../core/drawing/path.mjs'
import { outlineGeometry } from '../core/drawing/outline.mjs'
import { layout } from '../core/batch.mjs'
import { parse, toolsFor } from '../core/contracts.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { outlineCases, editTail } from '../scripts/outline-case.mjs'
import { inkEye } from '../scripts/ink-eye.mjs'
import { corner } from '../scripts/path-case.mjs'

const geometry = pathGeometry()
const digest = (s) => createHash('sha512').update(s).digest('hex')
const compile = outlineGeometry(geometry, clipper, digest)
const cases = outlineCases(),
  [layer, original] = cases[0]
const target = {
  projectId: 'test',
  sessionId: randomUUID(),
  workKey: randomUUID(),
  documentRef: 'a'.repeat(32),
  expectedRevision: 'b'.repeat(32),
}
const plane = runInNewContext((await readFile('apps/uxp/paint.js', 'utf8')) + '\npreparePlane', {
  geometry,
  compileOutline: compile,
  layout,
})
const at = ({ mask, area: { bounds: b } }, x, y) => mask[(y - b.top) * (b.right - b.left) + x - b.left]

test('only explicit outline profiles expose the recipe and variable width operations', () => {
  for (const brushes of [false, true]) {
    const req = { ...target, operations: cases[0] }
    assert.throws(() => parse('ps_plan', req, true, brushes, false))
    assert.deepEqual(parse('ps_plan', req, true, brushes, true).operations, cases[0])
    const job = {
      projectId: target.projectId,
      sessionId: target.sessionId,
      action: 'source',
      requestId: randomUUID(),
    }
    assert.throws(() => parse('ps_job', job, true, brushes, false))
    assert.deepEqual(parse('ps_job', job, true, brushes, true), job)
    for (const outlines of [true, false]) {
      const tools = toolsFor({
        document: true,
        paint: true,
        job: true,
        pathFill: true,
        compileOutline: outlines ? compile : undefined,
        assets: brushes,
      })
      const schema = JSON.stringify(tools.find((t) => t.name === 'ps_plan').inputSchema)
      assert.equal(schema.includes('path.stroke'), outlines)
      assert.equal(schema.includes('brush.stroke'), brushes)
    }
  }
  assert.equal(layout(cases[0], geometry.compile), null)
  assert.throws(() => plane(cases[0], true, true, false), /PROTECTED/)
})
test('Q05 and layered eye cases pass schema, layout and the bundled panel with matching contours', () => {
  for (const operations of [...cases, ...inkEye()]) {
    const req = { ...target, operations }
    assert.deepEqual(parse('ps_plan', req, true, true, true), req)
    const area = layout(operations, geometry.compile, null, compile)
    assert.ok(area.retainedPaths === 1 && area.pixels <= 131072)
    const p = plane(operations, true, false, true)
    if (operations[1].op === 'path.stroke') {
      assert.match(area.outline.digest, /^[0-9a-f]{128}$/)
      assert.deepEqual(area.outline, p.outline)
      assert.ok(p.parts.every((s) => s.closed))
      assert.equal(p.mask.includes(1), true)
    }
  }
})
test('zero length, near-zero, singular handles, off-canvas and over-budget inputs stop at planning', () => {
  const base = cases[7][1]
  const center = (...points) => ({ closed: false, points: points.map(([x, y]) => corner(x, y)) })
  for (const shape of [
    center([80, 72], [80, 72]),
    center([80, 72], [80.00001, 72]),
    center([80, 72], [80.5, 72]),
    center([0, 0], [200, 40]),
    center([80, 72], [1025, 72]),
    center([20, 20], [902, 900]),
    center(...Array.from({ length: 17 }, (_, i) => [i + 20, 50])),
    center([100, 50], [900, 50], [100, 50], [900, 50]),
    { closed: false, points: [{ kind: 'smooth', anchor: [30, 30] }, corner(96, 32)] },
  ])
    assert.equal(layout([layer, { ...base, center: shape }], geometry.compile, null, compile), null)
})
test('malformed width curves, cap mismatch and unknown intent cannot silently change the stroke', () => {
  for (const change of [
    {
      widths: [
        [0, 0],
        [1, 0],
      ],
    },
    {
      widths: [
        [0, 0],
        [0.5, 0],
        [1, 0],
      ],
    },
    {
      widths: [
        [0, 0],
        [0.2, 65],
        [1, 0],
      ],
    },
    {
      widths: [
        [0, 0],
        [0.2, NaN],
        [1, 0],
      ],
    },
    {
      widths: [
        [0, 0],
        [0.2, 4],
        [0.2, 6],
        [1, 0],
      ],
    },
    {
      widths: [
        [0.1, 0],
        [0.5, 12],
        [1, 0],
      ],
    },
    {
      widths: [
        [0, 0],
        [0.5, 12],
        [0.99, 0],
      ],
    },
    { caps: ['tip', 'round'] },
    { caps: [] },
    { caps: ['tip', 'arrow'] },
    { target: 'active' },
    { pressure: true },
    { rgb: [255, 256, 0] },
    { keep: 0 },
    { hue: 20 },
  ])
    assert.throws(() => compile({ ...original, ...change }))
  const closed = cases[6][1]
  assert.throws(() =>
    compile({
      ...closed,
      widths: [
        [0, 6],
        [1, 9],
      ],
    })
  )
  assert.throws(() => compile({ ...closed, caps: ['round', 'round'] }))
  assert.equal(layout([layer, original, original], geometry.compile, null, compile), null)
})
test('acute turns, reversals and self intersections stay solid and preserve the intended holes', () => {
  const [, , , turn, back, cross, ring, short] = cases.map((ops) => compile(ops[1]))
  assert.equal(at(turn, 394, 507), 1)
  assert.equal(at(back, 800, 566), 1)
  assert.equal(back.area.bounds.left, 636)
  assert.equal(back.area.bounds.right, 902)
  assert.equal(at(cross, 232, 827), 1)
  assert.equal(at(cross, 232, 774), 0)
  assert.equal(at(ring, 530, 820), 0)
  assert.equal(at(ring, 529, 736), 1)
  assert.equal(ring.area.outline.holes, 1)
  assert.equal(cross.area.outline.holes, 1)
  assert.equal(short.area.outline.lengthPx, 16)
  assert.equal(short.area.bounds.right - short.area.bounds.left, 30)
})
test('width stops follow distance through uneven segments and repeated points', () => {
  const base = cases[7][1]
  const center = { closed: false, points: [100, 110, 110, 255, 300].map((x) => corner(x, 500)) }
  const compiled = compile({
    ...base,
    center,
    caps: ['flat', 'flat'],
    widths: [
      [0, 6],
      [0.75, 24],
      [1, 6],
    ],
  })
  assert.equal(compiled.area.outline.lengthPx, 200)
  assert.equal(at(compiled, 250, 510), 1)
  assert.equal(at(compiled, 120, 510), 0)
  assert.equal(at(compiled, 296, 510), 0)
  assert.deepEqual(compiled.area.bounds, { left: 100, right: 300, top: 488, bottom: 512 })
})
test('editing the last width interval preserves the exact prefix and changes the tail', () => {
  const a = compile(original),
    b = compile(editTail(cases[0])[1])
  assert.deepEqual(a.area.bounds, b.area.bounds)
  const prefix = (s) =>
    s.parts[0].points
      .map((p) => p.anchor)
      .filter((p) => p[0] < 640)
      .sort((u, v) => u[0] - v[0])
  assert.deepEqual(prefix(a), prefix(b))
  assert.notEqual(a.area.outline.digest, b.area.outline.digest)
  const { left, right } = a.area.bounds
  let changed = 0
  for (let i = 0; i < a.mask.length; i++)
    if (a.mask[i] !== b.mask[i]) {
      assert.ok(left + (i % (right - left)) >= 640)
      changed++
    }
  assert.ok(changed > 500)
  assert.deepEqual(original, outlineCases()[0][1])
})
test('gently varied S curves do not detach numerical slivers at joins', () => {
  for (let i = 0; i < 30; i++) {
    const op = structuredClone(original)
    op.center.points[0].outgoing[1] += i * 3
    op.widths[2][1] = 4 + i
    assert.equal(compile(op).parts.length, 1)
  }
})
test('the host must confirm the exact planned contours, including during verification', async () => {
  for (const mismatch of [false, true]) {
    const host = mockReader()
    host.docs.length = 1
    const doc = host.docs[0]
    doc.layers.forEach((l, i) => (l.selected = i === 0))
    doc.work = { key: target.workKey, origin: 'copy', active: true, paths: 4, batches: 0 }
    host.pathFill = true
    host.compileOutline = compile
    host.document = assert.fail
    host.paint = async ({ guard }, signal, validate) => {
      doc.version = '2'
      doc.work.batches++
      doc.work.paths++
      doc.layers[0].selected = false
      doc.layers.unshift({ ...doc.layers[0], key: '77', name: layer.name, selected: true })
      const outline = structuredClone(guard.outline)
      if (mismatch) outline.digest = 'a'.repeat(128)
      return validate({
        docs: [doc],
        outcome: 'committed',
        layerVerified: true,
        layerKey: '77',
        compositeVerified: true,
        structureVerified: true,
        pathsVerified: true,
        paintedPixels: 15931,
        outline,
      })
    }
    const call = createReader({ host })
    const { projectId, sessionId, documents } = (await call('ps_inspect', {})).data
    const bind = {
      projectId,
      sessionId,
      workKey: target.workKey,
      documentRef: documents[0].documentRef,
      expectedRevision: documents[0].observedRevision,
    }
    const p = (await call('ps_plan', { ...bind, operations: cases[0] })).data
    const r = (await call('ps_apply', { ...bind, planId: p.planId, requestId: randomUUID() })).data
    if (mismatch) assert.equal(r.code, 'UNKNOWN')
    else assert.deepEqual(r.appliedOps, ['layer.create', 'path.stroke'])
  }
})
