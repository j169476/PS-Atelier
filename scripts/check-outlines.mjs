import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { outlineCases, editTail } from './outline-case.mjs'
import { inkEye } from './ink-eye.mjs'
const sha = (b) => createHash('sha256').update(b).digest('hex')
export async function checkOutlines({ call, home, caps, base, documents, reference, results, study }) {
  assert.ok(
    caps.backend === 'panel' && caps.paint.operations.includes('path.stroke') && caps.pixels === 'full'
  )
  assert.ok(documents.length === 1 && !documents[0].work)
  const bind = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  const save = (name, data) =>
    writeFile(join(home, name + '.json'), JSON.stringify(data), { flag: 'wx', flush: true })
  const image = async (args) => (await call('ps_preview', args)).rgba.data
  const source = bind(documents[0])
  const workKey = randomUUID(),
    restoreKey = randomUUID(),
    versions = []
  await save('work', { workKey, restoreKey })
  const blank = await call('ps_document', { ...base, action: 'new', workKey })
  let target = bind(blank)
  console.log('Outline work created', home)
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
  const cases = study ? inkEye() : outlineCases()
  const invalid = structuredClone(outlineCases()[7])
  invalid[1].center.points[2].anchor[0] = 723.0001
  await call('ps_plan', { ...target, workKey, operations: invalid }, 'INVALID_ARGUMENT')
  assert.ok((await image(target)).equals(start))
  let composite = start,
    layer,
    original
  for (let i = 0; i < cases.length; i++) {
    const operations = !study && i === 1 ? editTail(original, 192) : cases[i]
    assert.deepEqual(operations, cases[i])
    const plan = await call('ps_plan', { ...target, workKey, operations })
    const variable = operations[1].op === 'path.stroke'
    assert.ok(plan.retainedPaths === 1 && (!variable || plan.outline.version === 1))
    const apply = { ...target, workKey, planId: plan.planId, requestId: randomUUID() }
    await save('stroke-' + i, apply)
    const result = await call('ps_apply', apply)
    assert.deepEqual(result.outline, plan.outline)
    assert.ok(result.checks.includes('fill-mask'))
    const job = (action) => call('ps_job', { ...base, requestId: apply.requestId, action })
    const live = await job('reconcile')
    assert.ok(live.liveVerified && live.work.paths === i + 1)
    const status = await job('status')
    assert.deepEqual(status.appliedOps, ['layer.create', operations[1].op])
    assert.equal(status.operations, undefined)
    if (variable) {
      const recipe = await job('source')
      assert.deepEqual(recipe.operations, operations)
      if (i === 0) original = recipe.operations
    } else {
      await call('ps_job', { ...base, requestId: apply.requestId, action: 'source' }, 'OUTLINE_SOURCE')
    }
    const replay = await call('ps_apply', apply)
    assert.ok(replay.replayed && replay.paintedPixels === result.paintedPixels)
    target = bind(result)
    const info = await call('ps_inspect', target)
    assert.ok(info.layerCount === i + 2 && info.work.batches === i + 1)
    assert.equal(info.layers[0].name, operations[0].name)
    layer = await image({ ...target, layerRef: info.layers[0].layerRef })
    const next = await image(target)
    let painted = 0
    for (let j = 0; j < next.length; j += 4) {
      if (!layer[j + 3]) assert.equal(next.readUInt32BE(j), composite.readUInt32BE(j))
      else painted++
    }
    assert.equal(painted, result.paintedPixels)
    composite = next
    const { vertices, contours, holes, lengthPx, digest } = plan.outline ?? {}
    results.push({
      name: operations[0].name,
      vertices,
      contours,
      holes,
      lengthPx,
      digest,
      painted,
      layer: sha(layer),
      sourceVerified: variable,
      liveVerified: true,
      replay: true,
    })
    console.log('Verified', operations[0].name, painted, variable ? { vertices, holes } : 'fill')
  }
  await checkpoint(cases.length)
  const restored = await call('ps_checkpoint', {
    ...base,
    workKey,
    action: 'restore',
    checkpointId: versions[0].checkpointId,
    restoreKey,
  })
  assert.ok(restored.verified && !restored.opened && restored.sourceUnchanged)
  assert.ok((await image(source)).equals(reference.full))
  await save('restore', { workKey, restoreKey, versions })
  results.push({
    nearZeroRejected: true,
    originalUnchanged: true,
    initial: sha(start),
    layer: sha(layer),
    composite: sha(composite),
    paths: cases.length,
    restored: true,
  })
}
