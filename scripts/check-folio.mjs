// Real stdio endpoint. Only creates isolated fixtures and disposable copies.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile, mkdir, readFile, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { register, head, baseFor, stageHand, digestFile, materialize } from '../adapters/folio-store.mjs'
import { runtime } from '../adapters/identity.mjs'
import { connectFolio } from './folio-client.mjs'
import { readPsd } from 'ag-psd'
const native = process.argv.includes('--native')
const slot = process.argv.includes('--shelf') ? process.argv[process.argv.indexOf('--shelf') + 1] : undefined
await mkdir(runtime, { recursive: true })
const dir = await mkdtemp(join(runtime, 'check27-')),
  path = join(dir, 'test.png')
const w = 320,
  h = 240
const img = new PNG({ width: w, height: h })
for (let y = 0; y < h; y++)
  for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4
    img.data.set([90 + (x % 24) * 3, 100 + (y % 16) * 6, 70 + ((x + y) % 8) * 9, 255], k)
  }
const original = Buffer.from(img.data)
const box = { left: 210, top: 14, right: 230, bottom: 30 }
for (let y = 14; y < 30; y++) for (let x = 210; x < 230; x++) img.data.set([0, 0, 0, 255], 4 * (w * y + x))
await writeFile(path, PNG.sync.write(img))
const { projectId, revision } = await register(path)
const base = baseFor(projectId),
  cfg = { native, slot }
let c = await connectFolio(projectId, cfg)
async function save() {
  const exportId = randomUUID()
  const r = await c.call('ps_export', { exportId })
  assert.ok(r.verified)
  return join(base, 'export-' + exportId, 'master.psd')
}
const result = { projectId }
try {
  console.log('Bound', projectId)
  assert.equal(c.caps.revision, revision)
  for (const topic of [
    'selection',
    'extract',
    'warpOptions',
    'repairOptions',
    'patch',
    'shelf',
    ...(native ? ['native'] : []),
  ])
    assert.ok((await c.call('ps_help', { topic })).schema)
  const view = await c.call('ps_view', { edge: 160 })
  assert.deepEqual(view.pixelToDocument, [2, 0, 0, 2, 0, 0])
  const patch = await c.plan({
    edits: [
      {
        type: 'patch',
        name: 'Repair',
        source: 1,
        selection: { kind: 'rect', box },
        repair: { kind: 'clone', shift: [48, 0] },
      },
    ],
  })
  const preview = await c.call('ps_view', { planId: patch.planId })
  assert.deepEqual(PNG.sync.read(preview.image).data, original)
  const applied = await c.apply(patch)
  assert.equal(applied.proof.delta.count, 320)
  assert.equal((await c.call('ps_view')).image.compare(preview.image), 0)
  result.repair = applied.proof.delta
  const layers = await c.plan({
    edits: [
      {
        type: 'extract',
        source: 1,
        name: 'Highlight',
        selection: {
          kind: 'polygon',
          points: [
            [20, 12],
            [178, 41],
            [134, 150],
            [58, 112],
          ],
        },
      },
      {
        type: 'warp',
        ids: [3],
        warp: { kind: 'push', pins: [{ from: [100, 75], to: [110, 72], radius: 36 }], fixed: [[59, 54]] },
      },
      { type: 'empty', name: 'Strokes' },
    ],
  })
  const sampled = await c.call('ps_measure', {
    layer: 3,
    planId: layers.planId,
    points: [
      [59, 54],
      [110, 72],
    ],
  })
  assert.deepEqual(
    sampled.points[0].rgba,
    Array.from(original.subarray(4 * (w * 54 + 59), 4 * (w * 54 + 59) + 4))
  )
  await c.apply(layers)
  const paths = Array.from({ length: 1000 }, (_, i) => {
    const x = 2 + 6 * (i % 50),
      y = 161 + Math.floor(i / 50) * 4
    return [
      [
        [x, y],
        [x, y],
        [x + 1, y - 1],
      ],
      [
        [x + 2, y + 2],
        [x + 4, y],
        [x + 4, y],
      ],
    ]
  })
  const edits = []
  if (slot) {
    const { assetRevision, rows } = await c.call('ps_brush_search', { source: 'external', limit: 2 })
    edits.push({
      type: 'shelf',
      id: 4,
      index: rows.at(-1).index,
      assetRevision,
      paths,
      color: [0, 0, 0],
      overrides: { size: 2 },
    })
  } else
    edits.push({
      type: 'strokes',
      id: 4,
      steps: paths.map((knots, i) => ({
        type: 'ink',
        knots,
        widths: [
          [0, 1],
          [1, 2],
        ],
        ink: {
          id: 's' + i,
          seed: i,
          renderer: 'ink-v1',
          hardness: 1,
          aspect: 1,
          spacing: 0.8,
          opacity: 1,
          flow: [
            [0, 1],
            [1, 1],
          ],
          grain: 0,
          colors: [
            [0, 12, 14, 17],
            [1, 30, 33, 44],
          ],
        },
      })),
    })
  const p = await c.plan({ edits })
  const draw = await c.apply(p)
  assert.equal(draw.proof.strokes, 1000)
  assert.ok(draw.proof.delta.count >= 1000)
  const file = await save()
  result.strokes = draw.proof
  const printed = readPsd(await readFile(file), {
    skipLayerImageData: true,
    skipThumbnail: true,
    skipCompositeImageData: true,
  })
  assert.equal(printed.children[3].name, 'Strokes')
  const restore = await c.plan({ restore: { step: 1, revision: applied.revision } })
  await c.apply(restore)
  assert.equal((await c.call('ps_view')).image.compare(preview.image), 0)
  await c.close()
  c = await connectFolio(projectId, cfg)
  const job = await c.call('ps_job', { requestId: draw.requestId })
  assert.equal(job.outcome, 'committed')
  const redo = await c.plan({ restore: { step: 3, revision: draw.revision } })
  const again = await c.apply(redo)
  assert.equal((await head(base)).doc.layers[3].name, 'Strokes')
  const change = await c.plan({ edits: [{ type: 'meta', id: 4, opacity: 80 }] })
  const tmp = await save()
  const second = await connectFolio(projectId, cfg)
  try {
    const old = await stageHand(projectId, tmp, again.revision, await digestFile(tmp))
    const r2 = await second.apply(
      await second.plan({ edits: [{ type: 'meta', id: 4, name: 'Manual highlights' }] })
    )
    await c.call('ps_apply', { requestId: change.requestId, planId: change.planId }, 'STALE_REVISION')
    await c.call('ps_capabilities')
    await c.call('ps_plan', { requestId: randomUUID(), hand: old.token }, 'MANUAL_CONFLICT')
    const hand = await stageHand(projectId, tmp, r2.revision, await digestFile(tmp))
    const manual = await c.apply(await c.plan({ hand: hand.token }))
    assert.equal(manual.proof.sha, await digestFile(tmp))
    result.reconnect = true
    result.staleBlocked = true
  } finally {
    await second.close()
  }
  if (native) {
    const normal = await c.call('ps_brush_search', {
      source: 'photoshop',
      group: '常规画笔',
      keyword: '硬边圆',
      limit: 12,
    })
    assert.ok(c.caps.supportedHostVersions.includes(normal.hostVersion))
    if (c.caps.hostVersion) assert.equal(c.caps.hostVersion, normal.hostVersion)
    assert.ok(normal.ready, 'Current brush cannot be restored on Photoshop ' + normal.hostVersion)
    console.log('Photoshop', normal.hostVersion)
    const indices = ['硬边圆', '硬边圆压力大小'].map((name) => {
      const row = normal.rows.find((r) => r.name === name)
      assert.ok(row, 'Missing test brush ' + name)
      return row.index
    })
    const overrides = { size: 24, opacity: 83, flow: 71, angle: 16, hardness: 62 }
    const preview = await c.call('ps_brush_preview', {
      source: 'photoshop',
      assetRevision: normal.assetRevision,
      indices,
      overrides,
    })
    assert.equal(preview.hostVersion, normal.hostVersion)
    assert.ok(preview.originalsIntact && preview.restored)
    assert.deepEqual(
      preview.rows.map((row) => row.index),
      indices
    )
    for (const row of preview.rows)
      for (const [key, value] of Object.entries(overrides)) assert.equal(row.effective[key], value, key)
    const { width, height } = PNG.sync.read(preview.image)
    assert.deepEqual([width, height], [600, 104])
    result.swatch = {
      host: preview.hostVersion,
      count: indices.length,
      width,
      height,
      overrides,
      restored: true,
    }
    console.log('Verified brush preview and restore', indices.length, width, height)
    const ops = [
      { type: 'duplicate', name: 'Moved', source: 'Highlight', opacity: 65, dx: 12, feather: 3 },
      { type: 'brightness', name: 'Values', brightness: 8, contrast: 6 },
      { type: 'smartBlur', name: 'Soft trial', source: 'Strokes', radius: 2 },
      {
        type: 'preset',
        name: 'Native',
        revision: normal.assetRevision,
        index: indices[0],
        points: [
          [25, 15],
          [165, 24],
          [240, 60],
        ],
        over: { size: 8 },
      },
      { type: 'paint', name: 'Hand paint 2' },
    ]
    const outcome = await c.apply(await c.plan({ native: ops }))
    result.host = outcome.proof.native
    assert.equal(result.host.host, normal.hostVersion)
    assert.ok(result.host.reopened && result.host.originalsIntact)
    result.master = await save()
  }
  await writeFile(join(dir, 'proof.json'), JSON.stringify(result, null, 2))
  console.log(dir, 'M27 passed', result.strokes.strokes, result.repair.count, result.host?.reopened)
} finally {
  await c.close()
}
