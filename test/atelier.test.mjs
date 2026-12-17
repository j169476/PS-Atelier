import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFile, writeFile, realpath, mkdtemp, readdir } from 'node:fs/promises'
import { readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { folioProtocol } from '../adapters/folio.mjs'
import { baseFor, register, head, stageHand, fork, readStep, digestFile } from '../adapters/folio-store.mjs'
import { composite, diff } from '../adapters/folio-psd.mjs'

test('preview opacity matches Photoshop byte quantization before compositing', () => {
  const layer = (v, opacity) => ({
    opacity,
    image: { width: 1, height: 1, data: Uint8Array.of(v, v, v, 255) },
  })
  const a = composite({ width: 1, height: 1, layers: [layer(0, 100), layer(78, 16)] })
  assert.equal(a.data[0], 13) // 78 × 41/255, rather than 78 × 0.16
})
async function fixture(atlas = false) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'folio-'))),
    file = join(base, 'base.png')
  const w = 93,
    h = 64,
    img = new PNG({ width: w, height: h })
  const left = new Uint8Array(w * h),
    right = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      img.data.set([x + 20, y, 55, 255], k * 4)
      if (x < 30 + y / 3) left[k] = 255
      else right[k] = 255
    }
  await writeFile(file, PNG.sync.write(img))
  const map = join(base, 'map.json')
  await writeFile(join(base, 'left.gray'), left)
  await writeFile(join(base, 'right.gray'), right)
  await writeFile(
    map,
    JSON.stringify([
      { file: 'left.gray', name: 'Left', group: 'One' },
      { file: 'right.gray', name: 'Right', group: 'Two' },
    ])
  )
  const { projectId, revision } = await register(file, { base, ...(atlas ? { atlas: map } : {}) })
  const dir = baseFor(projectId, base)
  async function session(pr = projectId) {
    const p = await folioProtocol(pr, { base })
    let binding
    const ask = async (name, args = {}, code) => {
      const result = await p.call(
        'ps_' + name,
        ['job', 'capabilities', 'help'].includes(name) ? args : { ...binding, ...args }
      )
      const d = result.data
      assert.equal(code ? d.code : d.status, code || 'ok', name + ' ' + d.code + ' ' + (d.field || ''))
      if (d.status === 'ok' && ['capabilities', 'apply'].includes(name))
        binding = { projectId: pr, revision: d.revision, sessionId: d.sessionId }
      return { ...d, image: result.image && PNG.sync.read(result.image) }
    }
    const info = await ask('capabilities')
    return {
      info,
      ask,
      plan: (edits, code) => ask('plan', { requestId: randomUUID(), edits }, code),
      apply: (p, code) => ask('apply', { planId: p.planId, requestId: p.requestId }, code),
    }
  }
  return { img, file, dir, base, projectId, revision, map, session, ...(await session()) }
}
test('trace masks make an exact composite with hidden source, independent groups and selected paint layer', async () => {
  const f = await fixture(true)
  const p = await f.plan([{ type: 'partition' }])
  assert.equal(p.details.delta.count, 0)
  const expected = (await f.ask('view', { planId: p.planId })).image
  assert.equal(diff(expected, f.img).count, 0)
  await f.apply(p)
  const exportId = randomUUID()
  const proof = await f.ask('export', { exportId })
  assert.ok(proof.verified)
  const dest = join(f.dir, 'export-' + exportId)
  const doc = readPsd(await readFile(join(dest, 'master.psd')), { useImageData: true, skipThumbnail: true })
  assert.equal(doc.children[0].hidden, true)
  assert.equal(doc.children[0].protected.all, true)
  assert.ok(doc.children[1].children[0].mask.imageData)
  assert.equal(doc.children.at(-1).id, doc.imageResources.layerSelectionIds[0])
  assert.equal(diff(PNG.sync.read(await readFile(join(dest, 'print.png'))), f.img).count, 0)
  const q = await f.plan([{ type: 'meta', id: 2, visible: false }])
  assert.ok(q.details.delta.count > 0)
  const points = await f.ask('measure', {
    points: [
      [0, 0],
      [3, 4],
      [90, 2],
    ],
    planId: q.planId,
  })
  assert.equal(points.points[0].rgba[3], 0)
  assert.equal(points.points[1].distance, 5)
  assert.equal(points.points[2].rgba[3], 255)
  await f.ask('export', { exportId }, 'CONFLICT')
})
test('atlas gaps, double assignment, traversal and changed inputs fail enrollment', async () => {
  const { base, file, map } = await fixture()
  const open = () => register(file, { base, atlas: map })
  await assert.rejects(register(file, { base, sha: '0'.repeat(64) }), /STALE_SOURCE/)
  const file2 = join(base, 'right.gray')
  await writeFile(file2, Buffer.alloc(93 * 64))
  await assert.rejects(open(), /MASK_EMPTY/)
  await writeFile(file2, Buffer.alloc(93 * 64, 255))
  await assert.rejects(open(), /MASK_OVERLAP/)
  await writeFile(file2, Buffer.from(Array.from({ length: 93 * 64 }, (_, i) => (i === 90 ? 255 : 0))))
  await assert.rejects(open(), /MASK_GAP/)
  await writeFile(map, JSON.stringify([{ file: '../x.gray', name: 'X' }]))
  await assert.rejects(open())
})
test('inspect pages, help and bounded region previews have reversible document coordinates', async () => {
  const f = await fixture()
  const box = { left: 11, top: 7, right: 83, bottom: 55 }
  const v = await f.ask('view', { edge: 36, box })
  assert.deepEqual(v.pixelToDocument, [2, 0, 0, 2, 11, 7])
  assert.equal(v.image.width, 36)
  assert.equal((await f.ask('help', { topic: 'extract' })).example.type, 'extract')
  await f.ask('help', { topic: '__proto__' }, 'UNKNOWN_TOPIC')
  await f.ask('view', { edge: 2049 }, 'INVALID_ARGUMENT')
  await f.ask('view', { box: { ...box, right: 98 } }, 'INVALID_ARGUMENT')
  await f.plan([{ type: 'meta', id: 1, opacity: 0 }], 'PROTECTED')
  await f.plan([{ type: 'empty', name: 'unsafe', path: 'a' }], 'INVALID_ARGUMENT')
  await f.ask('plan', { requestId: randomUUID(), native: [{ type: 'paint', name: 'a' }] }, 'NATIVE_DISABLED')
})
test('real PSD handoff yields a new immutable native branch, stale edits preserve both versions', async () => {
  const f = await fixture()
  const id = randomUUID()
  await f.ask('export', { exportId: id })
  const p = join(f.dir, 'export-' + id, 'master.psd'),
    sha = await digestFile(p)
  const ticket = await stageHand(f.projectId, p, f.revision, sha, f.base)
  const old = await f.session(),
    oldPlan = await old.plan([{ type: 'empty', name: 'changed' }])
  const fresh = await f.apply(await f.plan([{ type: 'duplicate', source: 1, name: 'Copy' }]))
  await old.apply(oldPlan, 'STALE_REVISION')
  await f.ask('plan', { requestId: randomUUID(), hand: ticket.token }, 'MANUAL_CONFLICT')
  const staged = await stageHand(f.projectId, p, fresh.revision, sha, f.base)
  await f.apply(await f.ask('plan', { requestId: randomUUID(), hand: staged.token }))
  assert.equal((await f.session()).info.kind, 'native')
  assert.equal(diff((await f.ask('view')).image, f.img).count, 0)
  const rev = await f.ask('checkpoint', { step: 0 })
  const restore = await f.ask('plan', {
    requestId: randomUUID(),
    restore: { step: 0, revision: rev.checkpoint.revision },
  })
  await f.apply(restore)
  assert.equal((await f.session()).info.kind, 'raster')
  assert.equal((await f.ask('job', { requestId: fresh.requestId })).revision, fresh.revision)
  assert.equal((await f.ask('job', { requestId: randomUUID() })).outcome, 'missing')
})
test('single-use plans, protected source, tile reuse, interruption and independent verified fork', async () => {
  const f = await fixture()
  const old = await f.plan([{ type: 'empty', name: 'Test' }])
  const p = await f.plan([{ type: 'duplicate', source: 1, name: 'Test' }])
  await f.apply(old, 'STALE_PLAN')
  await f.apply(p)
  await f.apply(p, 'STALE_PLAN')
  await f.ask('plan', { requestId: p.requestId, edits: [{ type: 'empty', name: 'Test' }] }, 'REQUEST_REUSED')
  const a = await head(f.dir)
  assert.deepEqual(a.doc.layers[0].image, a.doc.layers[1].image)
  const req = randomUUID()
  await writeFile(join(f.dir, 'pending'), JSON.stringify({ requestId: req, revision: a.revision }))
  assert.equal((await f.ask('job', { requestId: req })).outcome, 'unknown')
  assert.equal((await f.ask('capabilities')).writeEnabled, false)
  await f.plan([{ type: 'empty', name: 'Another' }], 'PENDING_JOB')
  const branch = await fork(f.dir, a, f.base)
  const other = await f.session(branch.projectId)
  assert.ok(other.info.writeEnabled)
  assert.equal(diff((await other.ask('view')).image, f.img).count, 0)
  await writeFile(join(f.dir, a.doc.layers[0].image.tiles[0][2] + '.blob'), Buffer.from('corrupt'))
  await f.ask('view', {}, 'CORRUPT_ASSET')
  assert.equal(diff((await other.ask('view')).image, f.img).count, 0)
})
test('feather follows the existing masked shape after moving a duplicate', async () => {
  const f = await fixture()
  const p = await f.plan([
    {
      type: 'extract',
      source: 1,
      name: 'Disk',
      selection: { kind: 'ellipse', box: { left: 5, top: 10, right: 55, bottom: 60 } },
    },
    { type: 'duplicate', source: 2, name: 'Offset' },
    { type: 'warp', ids: [3], warp: { kind: 'affine', shift: [12, 0] } },
    { type: 'mask', id: 3, selection: { kind: 'alpha', feather: 3 } },
    { type: 'meta', id: 1, visible: false },
  ])
  const q = await f.ask('measure', {
    planId: p.planId,
    layer: 3,
    points: [
      [17, 10],
      [42, 35],
      [17, 35],
    ],
  })
  const a = q.points.map((pt) => pt.rgba[3])
  assert.equal(a[0], 0)
  assert.equal(a[1], 255)
  assert.ok(a[2] > 0 && a[2] < 255)
  await f.plan([{ type: 'meta', id: 1, visible: false, above: 1 }], 'PROTECTED')
})
test('typed examples execute and native preflight can reject without freezing the project', async () => {
  const f = await fixture()
  const { example } = await f.ask('help', { topic: 'strokes' })
  await f.plan([{ type: 'empty', name: 'Pen' }, example])
  const native = await folioProtocol(f.projectId, { base: f.base, native: true })
  const { sessionId } = (await native.call('ps_capabilities', {})).data
  const input = { projectId: f.projectId, revision: f.revision, sessionId, requestId: randomUUID() }
  const p = await native.call('ps_plan', {
    ...input,
    native: [{ type: 'duplicate', name: 'Point', source: 'Missing' }],
  })
  const denied = await native.call('ps_apply', { ...input, planId: p.data.planId })
  assert.equal(denied.data.status, 'error')
  assert.notEqual(denied.data.code, 'UNKNOWN')
  assert.equal((await f.ask('capabilities')).writeEnabled, true)
})
test('inpaint recovers a linear gradient independent of hidden pixels and refuses open holes', async () => {
  const f = await fixture(),
    box = { left: 31, top: 21, right: 46, bottom: 37 }
  const patch = {
    type: 'patch',
    name: 'Inferred',
    source: 1,
    selection: { kind: 'rect', box },
    repair: { kind: 'inpaint' },
  }
  const p = await f.plan([patch])
  assert.equal(p.details.delta.count, 0)
  await f.plan([{ ...patch, selection: { kind: 'rect', box: { ...box, left: 0 } } }], 'OPEN_BOUNDARY')
})
test('a pinned tracing plan resolves intersecting materials by stack order', async () => {
  const { buildAtlas } = await import('../adapters/folio-atlas.mjs')
  const f = await fixture(),
    path = join(f.base, 'plan.json')
  const source = await digestFile(f.file)
  const part = (name, left, right) => ({
    name,
    group: 'Detail',
    selection: { kind: 'rect', box: { left, top: 10, right, bottom: 25 } },
  })
  const plan = { source, base: { name: 'Ground' }, parts: [part('A', 10, 30), part('B', 20, 40)] }
  const out = join(f.base, 'atlas')
  await writeFile(path, JSON.stringify(plan))
  const r = await buildAtlas(f.file, path, out)
  assert.deepEqual(r.counts, [93 * 64 - 450, 150, 300])
  const { projectId } = await register(f.file, { atlas: r.atlas, base: f.base, sha: source })
  const c = await f.session(projectId)
  assert.equal((await c.plan([{ type: 'partition' }])).details.delta.count, 0)
  await writeFile(path, JSON.stringify({ ...plan, source: '0'.repeat(64) }))
  await assert.rejects(buildAtlas(f.file, path, out), /STALE_SOURCE/)
})
test('batch warp, alpha and targeted correction outside protected zone are measurable before commit', async () => {
  const f = await fixture()
  const box = { left: 30, top: 10, right: 43, bottom: 27 }
  const p = await f.plan([
    { type: 'extract', source: 1, name: 'Halo', selection: { kind: 'rect', box } },
    { type: 'warp', ids: [2], warp: { kind: 'affine', shift: [10, 0] } },
    { type: 'mask', id: 2, selection: { kind: 'alpha', feather: 1 } },
    { type: 'meta', id: 2, opacity: 65 },
  ])
  const delta = (await f.ask('view', { planId: p.planId, difference: true })).image
  assert.ok(p.details.delta.count > 0)
  assert.equal(delta.data[3], 0)
  assert.equal((await f.ask('view')).image.data.compare(f.img.data), 0)
  await f.apply(p)
  assert.equal((await f.ask('inspect', { limit: 1 })).next, 1)
  assert.equal((await f.ask('inspect', { query: 'halo' })).rows[0].opacity, 65)
})
