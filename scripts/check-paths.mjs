import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathCase } from './path-case.mjs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
export async function checkPaths({ call, home, caps, base, documents, reference, results }) {
  assert.ok(caps.backend === 'panel' && caps.paint.operations.includes('path.fill') && caps.pixels === 'full')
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
  const initial = await call('ps_document', { ...source, action: 'copy', workKey })
  let target = bind(initial)
  console.log('Path work created', home)
  const checkpoint = async (layers, paths) => {
    const cp = { ...base, workKey, checkpointId: randomUUID() }
    const { checkpoint: v } = await call('ps_checkpoint', { ...target, ...cp, action: 'create' })
    assert.equal(v.layers, layers)
    assert.equal(v.paths, paths)
    assert.match(v.pathDigest, /^[0-9a-f]{64}$/)
    assert.deepEqual((await call('ps_checkpoint', { ...cp, action: 'verify' })).checkpoint, v)
    versions.unshift(v)
  }
  const start = await image(target)
  assert.ok(start.equals(reference.full))
  assert.equal(initial.work.paths, 4)
  await checkpoint(18, 4)
  let composite = start,
    layer
  for (const keep of [true, false]) {
    const operations = pathCase(keep)
    const plan = await call('ps_plan', { ...target, workKey, operations })
    assert.equal(plan.retainedPaths, Number(keep))
    assert.equal(plan.pixelCount, 'upperBound')
    assert.equal(plan.pixels, keep ? 25200 : 7680)
    const apply = { ...target, workKey, planId: plan.planId, requestId: randomUUID() }
    await save(keep ? 'retain' : 'temporary', apply)
    const result = await call('ps_apply', apply)
    assert.ok(result.checks.includes('paths') && result.checks.includes('fill-mask'))
    const job = await call('ps_job', { ...base, action: 'status', requestId: apply.requestId })
    assert.deepEqual(job.appliedOps, ['layer.create', 'path.fill'])
    assert.equal(job.paintedPixels, result.paintedPixels)
    assert.equal(job.outcome, 'committed')
    const live = await call('ps_job', { ...base, action: 'reconcile', requestId: apply.requestId })
    assert.ok(live.liveVerified && live.work.paths === 5 && live.paintedPixels === job.paintedPixels)
    const repeated = await call('ps_apply', apply)
    assert.ok(repeated.replayed && repeated.paintedPixels === job.paintedPixels)
    target = bind(result)
    const after = await call('ps_inspect', target)
    assert.ok(after.work.active && after.work.paths === 5 && after.layerCount === (keep ? 19 : 20))
    const next = await image(target)
    layer = await image({ ...target, layerRef: after.layers[0].layerRef })
    let painted = 0,
      partial = 0,
      changed = 0
    for (let i = 0; i < layer.length; i += 4) {
      const alpha = layer[i + 3]
      const x = (i / 4) % 1024,
        y = Math.floor(i / 4096)
      if (keep) {
        // Independent analytic checks in object space. The test cubic
        // approximates an ellipse. Avoid its antialiased perimeter.
        const u = 0.8 * (x + 0.5 - 300) + 0.6 * (y + 0.5 - 420)
        const v = -0.6 * (x + 0.5 - 300) + 0.8 * (y + 0.5 - 420)
        const r = Math.hypot(u / 80, v / 60)
        if (r > 1.04 || (Math.abs(u) > 10 && Math.abs(u) < 46 && Math.abs(v) < 16)) assert.equal(alpha, 0)
        if (r < 0.96 && (Math.abs(u) < 6 || Math.abs(u) > 50 || Math.abs(v) > 20)) assert.equal(alpha, 255)
      } else {
        const inBox = (x1, y1, x2, y2) => x >= x1 && x < x2 && y >= y1 && y < y2
        const filled = inBox(454, 350, 550, 430) && (!inBox(462, 358, 542, 422) || inBox(494, 374, 510, 406))
        assert.equal(alpha, filled ? 255 : 0)
      }
      const same = next.readUInt32BE(i) === composite.readUInt32BE(i)
      if (!same) changed++
      if (!alpha) assert.ok(same)
      else {
        painted++
        if (alpha !== 255) partial++
        else for (let c = 0; c < 3; c++) assert.equal(next[i + c], operations[1].rgb[c])
      }
    }
    assert.equal(painted, result.paintedPixels)
    if (keep) assert.ok(partial > 0)
    else assert.ok(painted === 3072 && partial === 0)
    results.push({
      keep,
      paths: after.work.paths,
      painted,
      partial,
      changed,
      unchanged: 1048576 - changed,
      upperBound: plan.pixels,
      maxRoundingPx: plan.maxRoundingPx,
      verifiedReplay: true,
      liveReconciled: true,
    })
    composite = next
    console.log('Verified', keep ? 'retained' : 'temporary', painted, 'pixels,', partial, 'partial')
  }
  await checkpoint(20, 5)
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
    originalUnchanged: true,
    initial: sha(start),
    layer: sha(layer),
    composite: sha(composite),
    paths: versions[0].paths,
    restored: true,
  })
}
