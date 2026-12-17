import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
const rect = (left, top, right, bottom) => ({ left, top, right, bottom })
const save = (home, name, data) => writeFile(join(home, name), data, { flag: 'wx', flush: true })
function evidence(home, name, data, count) {
  const { width, height, data: bytes } = data.rgba
  assert.deepEqual([width, height], [data.evidence.width, data.evidence.height])
  let white = 0
  for (let y = 0; y < height; y++)
    for (let x = (2 * width) / 3; x < width; x++) {
      const v = bytes.readUInt32BE((y * width + x) * 4)
      if (v === 0xffffffff) white++
      else assert.equal(v, 255)
    }
  assert.equal(white, count)
  return save(home, name + '.png', PNG.sync.write(data.rgba))
}
function recorder(call, results, args) {
  return async (caseName, extra, verdict, reason) => {
    const data = await call('ps_verify', { ...args, ...extra })
    const { rgba, ...report } = data
    results.push({ caseName, ...report })
    console.log(caseName, data.verdict, data.reasons.join(','), data.actual?.count, data.outside?.count)
    assert.equal(data.verdict, verdict)
    assert.deepEqual(data.reasons, reason ? [reason] : [])
    assert.deepEqual(data.appliedOps, [])
    return data
  }
}

// Two audited, isolated renderings of the same study. Only the gray mask
// changed. The leftmost pixel is invisible in the flattened image.
export async function checkStudy({ caps, call, home, results }) {
  assert.ok(caps.available && !caps.photoshopConnected && !caps.writeEnabled)
  const { projectId, sessionId, pixels } = caps
  const { width, height, ...ids } = caps.verification.pair
  assert.equal(width, 1536)
  assert.equal(height, 1536)
  const regions = [rect(896, 192, 1025, 321)]
  const args = { projectId, sessionId, ...ids, addedLayers: 0, addedPaths: 0, maskIndex: 11, regions }
  const verify = recorder(call, results, args)
  const bounds = rect(836, 128, 1092, 384)
  const crop = { plane: 'mask', index: 11, bounds }
  if (pixels === 'none') {
    await call('ps_verify', { ...args, evidence: crop }, 'PIXELS_DISABLED')
    await verify('metadata', {}, 'PASS')
    return
  }
  const mask = await verify('mask', { evidence: crop }, 'PASS')
  assert.equal(mask.raw.count, 0)
  assert.deepEqual(mask.masks, { count: 12853, bounds: regions[0] })
  await evidence(home, 'mask', mask, mask.masks.count)
  const visible = await verify('composite', { evidence: { plane: 'composite', bounds } }, 'PASS')
  assert.ok(visible.composite.count > 0 && visible.composite.count < mask.masks.count)
  await evidence(home, 'composite', visible, visible.composite.count)
  const leak = await verify(
    'one-pixel-mask',
    { regions: [rect(897, 192, 1025, 321)] },
    'FAIL',
    'OUT_OF_BOUNDS'
  )
  assert.deepEqual(leak.outside, { count: 1, bounds: rect(896, 256, 897, 257) })
  assert.ok(visible.composite.bounds.left >= 897)
  await call('ps_verify', { ...args, after: randomUUID() }, 'STALE_BINDING')
  await call('ps_verify', { ...args, evidence: { ...crop, bounds: rect(0, 0, 257, 256) } }, 'REGION_REQUIRED')
  await verify('absent-mask', { evidence: { ...crop, index: 1 } }, 'INCONCLUSIVE', 'PLANE_UNAVAILABLE')
}

// The paint plan explicitly permits every write. The independent check
// deliberately excludes a white-on-white pixel between the two swatches.
export async function checkVerify({ call, home, caps, base, documents, reference, results }) {
  assert.ok(caps.backend === 'panel' && caps.verification.source === 'checkpoints' && caps.pixels === 'full')
  assert.ok(documents.length === 1 && !documents[0].work)
  const workKey = randomUUID()
  await save(home, 'work.json', JSON.stringify({ workKey }))
  console.log('Verify work', home, workKey)
  const bind = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  const active = { ...base, workKey }
  let target = bind(await call('ps_document', { ...active, action: 'new' }))
  const cp = async (n) => {
    const checkpointId = randomUUID()
    const { checkpoint } = await call('ps_checkpoint', {
      ...target,
      ...active,
      checkpointId,
      action: 'create',
    })
    assert.equal(checkpoint.version, n)
    await save(home, 'version-' + n + '.json', JSON.stringify(checkpoint))
    return checkpointId
  }
  const paint = async (name, ...fills) => {
    const operations = [
      { op: 'layer.create', position: 'top', name },
      ...fills.map(([bounds, rgb]) => ({ op: 'pixel.fillRect', target: 'created', bounds, rgb })),
    ]
    const plan = await call('ps_plan', { ...target, ...active, operations })
    const next = await call('ps_apply', {
      ...target,
      ...active,
      planId: plan.planId,
      requestId: randomUUID(),
    })
    assert.equal(next.outcome, 'committed')
    target = bind(next)
  }
  const regions = [rect(80, 100, 96, 116), rect(176, 100, 192, 116)]
  const point = rect(136, 108, 137, 109)
  const bounds = rect(70, 90, 202, 126)
  const a = await cp(1)
  await paint('T22 Swatches', [regions[0], [87, 64, 157]], [regions[1], [47, 150, 172]])
  const b = await cp(2)
  await paint('T22 Protected point', [point, [255, 255, 255]])
  const c = await cp(3)
  const info = await call('ps_inspect', target)
  const pixel = await call('ps_preview', { ...target, layerRef: info.layers[0].layerRef, bounds: point })
  assert.deepEqual([...pixel.rgba.data], [255, 255, 255, 255])
  const tile = await call('ps_preview', { ...target, layerRef: info.layers[0].layerRef, bounds })
  assert.equal(tile.rgba.data.filter((v) => v !== 0).length, 4)
  const d = await cp(4)
  const args = { ...active, before: a, after: b, regions, addedLayers: 1, addedPaths: 0 }
  const verify = recorder(call, results, args)
  const valid = await verify('two-swatches', { evidence: { plane: 'composite', bounds } }, 'PASS')
  assert.equal(valid.composite.count, 512)
  assert.equal(valid.raw.count, 512)
  await evidence(home, 'swatches', valid, 512)
  const leak = await verify(
    'protected-gap',
    { after: c, addedLayers: 2, evidence: { plane: 'layer', index: 2, bounds } },
    'FAIL',
    'OUT_OF_BOUNDS'
  )
  assert.equal(leak.composite.count, 512)
  assert.equal(leak.raw.count, 513)
  assert.deepEqual(leak.outside, { count: 1, bounds: point })
  await evidence(home, 'point', leak, 1)
  await verify('structure', { addedLayers: 2 }, 'FAIL', 'STRUCTURE')
  const invisible = { before: b, after: c, regions: [point] }
  await verify('invisible', invisible, 'FAIL', 'MISSING_EFFECT')
  await verify('raw-only', { ...invisible, expect: 'pixels' }, 'PASS')
  const same = { before: c, after: d, addedLayers: 0 }
  await verify('no-change', same, 'FAIL', 'NO_CHANGE')
  await verify('unchanged', { ...same, regions: [], expect: 'unchanged' }, 'PASS')
  await verify('missing', { after: randomUUID() }, 'INCONCLUSIVE', 'CHECKPOINT_INVALID')
  await call('ps_verify', { ...args, before: b, after: a }, 'INVALID_ARGUMENT')
  await call('ps_verify', { ...args, sessionId: randomUUID() }, 'STALE_BINDING')
  const original = await call('ps_preview', bind(documents[0]))
  assert.ok(original.rgba.data.equals(reference.full))
  assert.equal((await call('ps_inspect', target)).layerCount, 3)
  await save(
    home,
    'verified.json',
    JSON.stringify({ workKey, target, checkpoints: [a, b, c, d], originalUnchanged: true })
  )
}
