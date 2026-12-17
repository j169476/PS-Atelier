// Scripted Codex MCP calls. Measure the actual pixels independently of the
// panel. No local image data, document names or tool options leave this PC.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { widths, pixelReader } from './measure.mjs'
const sha = (b) => createHash('sha256').update(b).digest('hex')
const full = { left: 0, top: 0, right: 1024, bottom: 1024 }
const read = (pixels) =>
  pixelReader({ sourceBounds: full, width: 1024, height: 1024, level: 0, components: 4 }, pixels)
export function compareStroke(curve, actual, manual) {
  assert.equal(actual.length, 4194304)
  assert.equal(manual.length, actual.length)
  const rx = widths(curve, read(actual)),
    ref = widths(curve, read(manual))
  let maxAlpha = 0,
    common = 0,
    union = 0,
    painted = 0
  for (let i = 0; i < actual.length; i += 4) {
    const a = actual[i + 3],
      b = manual[i + 3]
    common += Math.min(a, b)
    union += Math.max(a, b)
    maxAlpha = Math.max(maxAlpha, Math.abs(a - b))
    if (a) painted++
    if (a && b) for (let c = 0; c < 3; c++) assert.equal(actual[i + c], manual[i + c])
  }
  const maxWidth = +Math.max(...rx.map((n, i) => Math.abs(n - ref[i]))).toFixed(2)
  assert.ok(common > 0 && common / union > 0.995 && maxWidth <= 0.1 && maxAlpha <= 8)
  return { widths: rx, maxWidth, maxAlpha, overlap: common / union, painted }
}
export async function checkBrushes({ call, home, caps, base, documents, reference, results }) {
  assert.ok(
    caps.backend === 'panel' && caps.paint.operations.includes('brush.stroke') && caps.pixels === 'full'
  )
  assert.ok(documents.length === 1 && !documents[0].work)
  const bind = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  const save = (name, data) =>
    writeFile(join(home, name + '.json'), JSON.stringify(data), { flag: 'wx', flush: true })
  const image = async (args) => (await call('ps_preview', args)).rgba.data
  const source = bind(documents[0])
  const assets = await call('ps_assets', base)
  assert.ok(assets.canRestore && assets.presets.every((p) => p.status === 'ready' && p.matches === 1))
  const original = await call('ps_inspect', source)
  const refs = Array.from({ length: 4 }, (_, i) => {
    const found = original.layers.filter((l) => l.name === 'Manual-0' + (i + 1))
    assert.equal(found.length, 1)
    return found[0]
  })
  const workKey = randomUUID(),
    restoreKey = randomUUID(),
    versions = []
  await save('work', { workKey, restoreKey })
  const blank = await call('ps_document', { ...base, action: 'new', workKey })
  let target = bind(blank)
  console.log('Brush work created', home)
  const checkpoint = async (count) => {
    const cp = { ...base, workKey, checkpointId: randomUUID() }
    const { checkpoint: v } = await call('ps_checkpoint', { ...target, ...cp, action: 'create' })
    assert.equal(v.layers, count + 1)
    assert.equal(v.paths, count)
    assert.deepEqual((await call('ps_checkpoint', { ...cp, action: 'verify' })).checkpoint, v)
    versions.unshift(v)
  }
  const start = await image(target)
  assert.ok(start.every((n) => n === 255))
  await checkpoint(0)
  let composite = start,
    layer
  for (let i = 0; i < 4; i++) {
    const pressure = !!(i % 2),
      preset = i < 2 ? 'hard-round' : 'pressure-round'
    const curve = [
      [72, 342],
      [192, 48],
      [320, 472],
      [440, 182],
    ].map(([x, y]) => [x + (pressure ? 512 : 0), y + (i >= 2 ? 512 : 0)])
    const operations = [
      {
        op: 'layer.create',
        name: 'Q04-' + (i + 1) + ' ' + preset + (pressure ? ' ON' : ' OFF'),
        position: 'top',
      },
      {
        op: 'brush.stroke',
        target: 'created',
        keep: true,
        curve,
        pressure,
        preset,
        assetRevision: assets.assetRevision,
      },
    ]
    const plan = await call('ps_plan', { ...target, workKey, operations })
    assert.ok(plan.retainedPaths === 1 && plan.brush.trial === 'rollback' && plan.brush.preset === preset)
    assert.equal((await call('ps_assets', base)).assetRevision, assets.assetRevision)
    const apply = { ...target, workKey, planId: plan.planId, requestId: randomUUID() }
    await save('stroke-' + i, apply)
    const result = await call('ps_apply', apply)
    assert.ok(
      result.stroke.toolRestored && result.stroke.preset === preset && result.stroke.pressure === pressure
    )
    const fresh = await call('ps_assets', base)
    assert.equal(fresh.assetRevision, assets.assetRevision)
    assert.ok(fresh.presets.find((p) => p.preset === preset).trials[pressure ? 'on' : 'off'])
    const live = await call('ps_job', { ...base, requestId: apply.requestId, action: 'reconcile' })
    assert.ok(live.liveVerified && live.stroke.toolRestored)
    assert.deepEqual(live.appliedOps, ['layer.create', 'brush.stroke'])
    const replay = await call('ps_apply', apply)
    assert.ok(replay.replayed && replay.paintedPixels === result.paintedPixels)
    assert.deepEqual(replay.appliedOps, live.appliedOps)
    target = bind(result)
    const info = await call('ps_inspect', target)
    assert.ok(info.layerCount === i + 2 && info.work.paths === i + 1 && info.work.batches === i + 1)
    assert.deepEqual(info.layers[0].bounds, refs[i].bounds)
    layer = await image({ ...target, layerRef: info.layers[0].layerRef })
    const manual = await image({ ...source, layerRef: refs[i].layerRef })
    const diff = compareStroke(curve, layer, manual)
    assert.deepEqual(diff.widths, result.stroke.widths)
    assert.equal(diff.painted, result.paintedPixels)
    const next = await image(target)
    for (let j = 0; j < next.length; j += 4)
      if (!layer[j + 3]) assert.equal(next.readUInt32BE(j), composite.readUInt32BE(j))
    composite = next
    results.push({
      preset,
      pressure,
      curve,
      ...diff,
      trialWidths: result.stroke.trialWidths,
      toolRestored: true,
      liveVerified: true,
      replay: true,
      layer: sha(layer),
    })
    console.log('Verified', preset, pressure, diff.painted, diff.maxWidth, diff.maxAlpha, diff.overlap)
  }
  await checkpoint(4)
  const restored = await call('ps_checkpoint', {
    ...base,
    workKey,
    action: 'restore',
    checkpointId: versions[0].checkpointId,
    restoreKey,
  })
  assert.ok(restored.verified && !restored.opened && restored.sourceUnchanged)
  assert.ok((await image(source)).equals(reference.full))
  assert.equal((await call('ps_assets', base)).assetRevision, assets.assetRevision)
  await save('restore', { workKey, restoreKey, versions })
  results.push({
    originalUnchanged: true,
    initial: sha(start),
    layer: sha(layer),
    composite: sha(composite),
    paths: 4,
    restored: true,
  })
}
