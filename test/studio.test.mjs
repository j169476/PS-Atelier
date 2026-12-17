import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { PNG } from 'pngjs'
import { mask, selection, compose, offset } from '../core/studio.mjs'
import { warp } from '../core/warp.mjs'
import { createBook, openBook, imageBook, planeHash, forkBook } from '../adapters/project-book.mjs'
import { prepareEdit, verifyEdit, replaceStroke } from '../adapters/project-edit.mjs'
import { studioProtocol } from '../adapters/studio.mjs'
import { sha, colorPNG, verifyPNG } from '../adapters/edition.mjs'
import { grade, route } from '../core/skill-router.mjs'
const size = { width: 4096, height: 2560, dpi: 144, transparent: true }
const small = { ...size, width: 160, height: 96 }
const box = (left, top, right, bottom) => ({ left, top, right, bottom })
const pt = (x, y) => [
  [x, y],
  [x, y],
  [x, y],
]
const ink = {
  id: 'stem',
  seed: 2026,
  renderer: 'ink-v1',
  hardness: 0.45,
  aspect: 0.75,
  spacing: 1.5,
  opacity: 0.95,
  flow: [
    [0, 0.15],
    [1, 0.9],
  ],
  grain: 0.23,
  colors: [
    [0, 220, 95, 90],
    [1, 120, 86, 91],
  ],
}
const tip = {
  angle: 14,
  slope: 0.68,
  speed: [
    [0, 0],
    [1, 0.8],
  ],
  pressure: [
    [0, 0.85],
    [1, 0.5],
  ],
  texture: [
    [10, 50],
    [255, 77],
  ],
  scatter: 0.2,
  pickup: 0.48,
  wet: 0.6,
}
const stroke = {
  type: 'ink',
  knots: [pt(1, 28), pt(59, 82), pt(156, 35)],
  widths: [
    [0, 2],
    [0.46, 24],
    [1, 12],
  ],
  ink,
  tip,
}
const wash = {
  type: 'wash',
  axis: 'x',
  box: box(3, 8, 150, 70),
  stops: [
    [0, 155, 0, 22, 100],
    [1, 110, 0, 89, 255],
  ],
}
const paint = {
  kind: 'paint',
  layers: [
    {
      name: 'Bloom',
      steps: [wash, stroke, { ...wash, axis: 'radial', mode: 'erase', clip: box(20, 8, 60, 48) }],
    },
  ],
}
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'atelier-book-'))),
    data = join(dir, 'data')
  await mkdir(data)
  const opts = { id: randomUUID(), dir, data, secret: randomBytes(32) }
  const id = await createBook(opts, small)
  const book = await openBook(opts, id)
  return { opts, book, id, head: await book.current() }
}
test('4K textured path crosses tile boundaries with identical straight RGBA', () => {
  const s = { ...stroke, knots: [pt(80, 1110), pt(2111, 812), pt(4032, 1256)] }
  const a = compose(size, [s], null, 128),
    b = compose(size, [s], null, 512)
  assert.ok(a.box.right > 4000 && a.data.length > 4194304)
  assert.deepEqual(a, b)
  assert.notEqual(planeHash(a.data), planeHash(compose(size, [{ ...s, tip: {} }]).data))
  assert.throws(() => compose(small, [s]))
})
test('ordered overpaint, cutoff, ID collisions and selection algebra', () => {
  const steps = paint.layers[0].steps
  const a = compose(small, steps, undefined, 32),
    b = compose(small, [steps[0], steps[2], steps[1]])
  assert.notEqual(planeHash(a.data), planeHash(b.data))
  assert.throws(() => compose(small, [stroke, stroke]), /DUPLICATE/)
  assert.throws(
    () =>
      compose(small, [
        {
          ...stroke,
          tip: {
            texture: [
              [1, 2],
              [1, 2, 3],
            ],
          },
        },
      ]),
    /INVALID_INK/
  )
  const r = { box: box(0, 0, 100, 96), shape: 'ellipse', feather: 12 }
  const m = selection(
    mask.parse([
      r,
      { box: box(0, 0, 40, 96), combine: 'cut' },
      { box: box(0, 0, 70, 96), combine: 'intersect' },
    ]),
    small
  )
  assert.equal(m[48 * 160 + 37], 0)
  assert.equal(m[48 * 160 + 50], 255)
  assert.equal(m[48 * 160 + 71], 0)
  assert.ok(m.some((x) => x > 0 && x < 255))
  const rev = selection(mask.parse([{ ...r, inverse: true }]), small)
  assert.equal(rev[48 * 160 + 50], 0)
  assert.equal(rev[0], 255)
})
test('dependent pixels move at a controlled gain, independent of repeated edits', () => {
  const src = compose(small, [{ ...wash, box: box(7, 20, 150, 26) }])
  const a = [pt(7, 20), pt(80, 20), pt(150, 20)],
    b = [a[0], pt(80, 50), a[2]]
  const main = warp(src, a, b, small, 1),
    shade = warp(src, a, b, small, 0.5)
  for (const [p, y] of [
    [main, 50],
    [shade, 35],
    [src, 20],
  ])
    assert.ok(p.data[offset(p.box, 80, y) + 3])
  assert.throws(() => warp(src, a, [...b].reverse(), small, 1), /NON_MONOTONE/)
  const bad = structuredClone(b)
  bad[1][2][0]++
  assert.throws(() => warp(src, a, bad, small, 1), /HANDLE_CHANGE/)
})
test('profiled transparent exports keep alpha and reject damaged data', () => {
  const im = { width: 2, height: 1, data: Buffer.from([255, 100, 20, 32, 42, 90, 249, 255]) }
  const profile = Buffer.from('synthetic profile')
  const bytes = colorPNG(im, profile)
  verifyPNG(bytes, im, profile)
  assert.equal(PNG.sync.read(bytes).data[3], 32)
  assert.throws(() => verifyPNG(bytes, im, Buffer.from('other')))
  assert.throws(() => imageBook(Buffer.alloc(28)), /UNSUPPORTED/)
})
test('blank plan protects unknown IDs and can regenerate a middle stroke without changing later steps', async () => {
  const { book, head } = await fixture()
  await assert.rejects(prepareEdit(book, head, { kind: 'meta', id: 9, visible: false }), /PROTECTED/)
  const { bindings } = await prepareEdit(book, head, paint)
  bindings[0].id = 22
  const changed = replaceStroke(structuredClone(bindings), {
    kind: 'brush',
    stroke: 'stem',
    brush: { ink: { ...ink, hardness: 0.1 }, widths: stroke.widths },
  })
  assert.equal(changed.steps[1].ink.hardness, 0.1)
  assert.deepEqual(changed.steps[2], bindings[0].steps[2])
  assert.equal(bindings[0].steps[1].ink.hardness, 0.45)
  assert.notEqual(
    planeHash(compose(small, changed.steps).data),
    planeHash(compose(small, bindings[0].steps).data)
  )
})
test('revision chain rejects a racing writer and tampered records, forks keep confirmed recipes', async () => {
  const { book, head, opts } = await fixture()
  const bytes = Buffer.from('immutable test payload'),
    unit = randomUUID(),
    hash = sha(bytes)
  await book.reserve(head, unit, hash)
  assert.ok((await book.current()).frozen)
  await assert.rejects(book.reserve(head, randomUUID(), hash))
  const r = await book.publish(head, unit, bytes, { source: hash, bindings: [], writable: [], recipe: paint })
  assert.deepEqual(await book.bytesAt(1), bytes)
  await book.reserve(r, randomUUID(), hash)
  const other = await openBook(opts, await forkBook(opts, book, 1, hash))
  assert.deepEqual((await other.current()).recipe, paint)
  assert.equal((await other.current()).frozen, undefined)
  assert.ok((await book.current()).frozen)
  await writeFile(join(book.step(1), 'master.psd'), 'tampered')
  await assert.rejects(book.bytesAt(1), /STALE/)
  const f = join(other.step(1), 'commit.json')
  await writeFile(f, (await readFile(f, 'utf8')).replace('Bloom', 'Broom'))
  await assert.rejects(other.current(), /BAD_RECORD/)
})
test('proposed preview, replaced plan, wrong session, cancellation and ambiguous dispatch', async () => {
  const { book, head, opts, id } = await fixture()
  let calls = 0
  const bridge = {
    sessionId: randomUUID(),
    status: async () => ({ available: true }),
    project: async () => {
      calls++
      throw Error('LOST_REPLY')
    },
  }
  const api = await studioProtocol(opts, bridge, id),
    { call } = api
  assert.equal(api.tools.length, 8)
  const a = { sessionId: bridge.sessionId, revision: head.revision, projectId: id }
  const plan = () => call('ps_plan', { ...a, requestId: randomUUID(), edit: paint }).then((r) => r.data)
  const apply = (p, signal) => call('ps_apply', { ...a, requestId: p.requestId, planId: p.planId }, signal)
  assert.equal((await call('ps_inspect', { ...a, path: 'discard' })).data.code, 'INVALID_ARGUMENT')
  assert.equal((await call('ps_inspect', { ...a, sessionId: randomUUID() })).data.code, 'STALE_BINDING')
  const old = await plan(),
    p = await plan()
  assert.equal((await apply(old)).data.code, 'STALE_PLAN')
  const preview = await call('ps_preview', { ...a, planId: p.planId, plane: 0, box: box(0, 0, 96, 80) })
  assert.equal(sha(PNG.sync.read(preview.image).data), preview.data.sha256)
  assert.equal((await apply(p, AbortSignal.abort())).data.code, 'CANCELLED')
  assert.equal(calls, 0)
  assert.equal((await apply(p)).data.code, 'UNKNOWN')
  assert.equal((await call('ps_job', { requestId: p.requestId })).data.outcome, 'unknown')
  assert.ok((await book.current()).frozen)
  assert.equal((await plan()).code, 'UNKNOWN')
  assert.equal(calls, 1)
})
test('postflight rejects a changed protected layer, shifted path and wrong editable filter', () => {
  const row = { id: 1, hash: 'before' }
  const before = { layers: [row], planes: new Map([[1, { row }]]), paths: [{ name: 'guide', value: 1 }] }
  const plan = { before, ops: [], bindings: [], writable: [], e: { kind: 'checkpoint' } }
  const after = { ...before, size: small, dpi: small.dpi }
  assert.throws(() => verifyEdit(plan, { ...after, planes: new Map() }, small), /PROTECTED_LAYER_CHANGED/)
  assert.throws(
    () => verifyEdit(plan, { ...after, paths: [{ name: 'guide', value: 2 }] }, small),
    /PATH_DRIFT/
  )
  const smart = { id: 1, kind: 'smart', smart: 1, embedded: 'x' }
  const layer = {
    placedLayer: {
      filter: {
        list: [{ enabled: true, type: 'gaussian blur', filter: { radius: { units: 'Pixels', value: 5 } } }],
      },
    },
  }
  row.smart = 0
  row.embedded = 'x'
  plan.ops = [{ kind: 'native', effect: 'blur', id: 1, radius: 2 }]
  assert.throws(
    () => verifyEdit(plan, { ...after, planes: new Map([[1, { row: smart, layer }]]) }, small),
    /FILTER_DRIFT/
  )
})
test('router respects version and scope, grades evidence separately from priority', () => {
  const request = { id: 'example', version: 2 }
  const candidate = {
    ...request,
    scope: 'test',
    skills: [],
    evidence: { repeats: 1, subjects: 2, limitsRecorded: true },
  }
  const preset = { id: 'pen', style: 'example', version: 2, renderer: 'ink-v1' }
  const b = {
    photoshop: true,
    scope: 'test',
    technique: 'example-technique',
    request,
    candidate,
    preset,
    renderer: 'ink-v1',
  }
  assert.deepEqual(
    route(b).selected.map((s) => s.level),
    [0, 1, 2, 3]
  )
  assert.deepEqual(route({ ...b, scope: 'other' }).gaps, ['style-unavailable'])
  assert.deepEqual(route({ ...b, renderer: 'other' }).gaps, ['preset-incompatible'])
  assert.deepEqual(
    route({ ...b, request: undefined }).selected.map((s) => s.level),
    [0, 1]
  )
  assert.equal(grade(candidate.evidence), 'transferable')
  assert.equal(grade({ repeats: 2 }), 'reproduced')
  assert.equal(grade({ ...candidate.evidence, contradicted: true }), 'trial')
})
test('the published recipe and observation page remain usable from the source package', async () => {
  const guide = await readFile(new URL('../docs/STUDIO.md', import.meta.url), 'utf8')
  const example = JSON.parse(guide.split('```json')[1].split('```')[0])
  const { book, head } = await fixture()
  const plan = await prepareEdit({ ...book, meta: { ...small, width: 1600, height: 1000 } }, head, example)
  assert.deepEqual(
    plan.ops.map((o) => o.kind),
    ['new', 'new', 'group']
  )
  const blank = await prepareEdit(book, head, { kind: 'checkpoint' })
  assert.equal(blank.ops[0].name, 'Studio canvas')
  const html = await readFile(new URL('../scripts/studio-review.html', import.meta.url), 'utf8')
  assert.equal(html.split('/*STUDIO*/ null').length, 2)
  const script = html.split('<script>')[1].split('</script>')[0]
  assert.doesNotThrow(() => new Function(script))
})
test('native templates validate effect-specific inputs before reserving a project revision', async () => {
  const { book, head } = await fixture()
  const shape = {
    kind: 'native',
    effect: 'shape',
    name: 'Tile',
    colors: [[5, 34, 80]],
    box: box(20, 20, 70, 78),
  }
  assert.equal((await prepareEdit(book, head, shape)).ops[0].effect, 'shape')
  await assert.rejects(prepareEdit(book, head, { ...shape, box: box(5, 6, 220, 70) }), /OUTSIDE_CANVAS/)
  await assert.rejects(prepareEdit(book, head, { ...shape, radius: 2 }))
  await assert.rejects(prepareEdit(book, head, { ...shape, effect: 'gradient', box: undefined }))
  await assert.rejects(prepareEdit(book, head, { ...shape, effect: 'smart', id: 9 }))
  assert.equal((await book.current()).n, 0)
})
