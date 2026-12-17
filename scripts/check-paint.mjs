import { randomUUID, createHash } from 'node:crypto'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const sha = (b) => createHash('sha256').update(b).digest('hex')
export function calibrationBatch(layerName) {
  return [
    { op: 'layer.create', name: layerName, position: 'top' },
    {
      op: 'pixel.fillRect',
      target: 'created',
      bounds: { left: 28, top: 34, right: 92, bottom: 74 },
      rgb: [23, 114, 167],
    },
    {
      op: 'pixel.fillRect',
      target: 'created',
      bounds: { left: 104, top: 34, right: 168, bottom: 74 },
      rgb: [227, 98, 88],
    },
    {
      op: 'pixel.fillRect',
      target: 'created',
      bounds: { left: 28, top: 84, right: 168, bottom: 95 },
      rgb: [244, 181, 85],
    },
  ]
}
export async function checkPaint({
  call,
  raw,
  home,
  results,
  base,
  original,
  reference,
  blank,
  hold,
  checkpoints,
}) {
  const workKey = randomUUID()
  const binding = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  const reject = async (tool, input, expected) => {
    const r = await raw(tool, input)
    const d = r.structuredContent ?? JSON.parse(r.content[0].text)
    assert.equal(d.code, expected)
    assert.equal(r.isError, true)
    assert.deepEqual(d.appliedOps, [])
    results.push({ tool, denied: d.code })
  }
  const action = blank ? 'new' : 'copy'
  const layerName = 'T14 · ' + (blank ? 'Blank' : 'Copy')
  await writeFile(join(home, 'work.json'), JSON.stringify({ workKey, action, layerName }), { flag: 'wx' })
  const info = await call('ps_document', { ...(blank ? base : binding(original)), action, workKey })
  console.log('Work created', home, workKey)
  const target = binding(info)
  const before = await call('ps_inspect', target)
  assert.equal(before.layerCount, blank ? 1 : 18)
  const image = async (t) => (await call('ps_preview', t)).rgba.data
  const initial = await image(target)
  if (blank) assert.ok(initial.every((x) => x === 255))
  else assert.ok(reference.full.equals(initial))
  const versions = []
  const checkpoint = async (state, expectedLayers) => {
    const checkpointId = randomUUID(),
      args = { ...base, workKey, checkpointId }
    const created = await call('ps_checkpoint', { ...args, ...state, action: 'create' })
    const v = created.checkpoint
    assert.equal(v.version, versions.length + 1)
    assert.equal(v.layers, expectedLayers)
    assert.equal(v.paths, blank ? 0 : 4)
    assert.deepEqual((await call('ps_checkpoint', { ...args, action: 'verify' })).checkpoint, v)
    versions.unshift(v)
    const list = await call('ps_checkpoint', { ...base, action: 'list', workKey })
    assert.deepEqual(list.versions, versions)
    assert.equal(list.incomplete, 0)
    console.log('Verified PSD', v.version, v.layers, v.sha256)
  }
  if (checkpoints) await checkpoint(target, before.layerCount)
  const operations = calibrationBatch(layerName)
  const input = { ...target, workKey, operations }
  await reject('ps_plan', { ...input, ...binding(original) }, 'PROTECTED')
  await reject('ps_plan', { ...input, operations: [...operations, operations[1]] }, 'INVALID_ARGUMENT')
  await reject('ps_plan', { ...input, expectedRevision: '0'.repeat(32) }, 'STALE_REVISION')
  if (hold) {
    console.log('Ready for window check', home)
    await writeFile(join(home, 'ready.json'), JSON.stringify({ workKey }), { flag: 'wx' })
    const end = Date.now() + 180000
    let ready = false
    while (Date.now() < end) {
      await delay(400)
      try {
        ready = (await readFile(join(home, 'continue.txt'), 'utf8')).trim() === workKey
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
      if (ready) break
    }
    assert.ok(ready, 'Timed out without painting')
  }
  const plan = await call('ps_plan', input)
  assert.deepEqual(plan.appliedOps, [])
  assert.equal(plan.pixels, 6660)
  assert.deepEqual(await call('ps_inspect', target), before)
  assert.ok((await image(target)).equals(initial))
  console.log('Plan left metadata and pixels unchanged', plan.pixels)
  const apply = { ...target, workKey, planId: plan.planId, requestId: randomUUID() }
  await writeFile(join(home, 'apply.json'), JSON.stringify(apply), { flag: 'wx' })
  const result = await call('ps_apply', apply)
  console.log('Outcome', result.outcome, result.checks)
  assert.equal(result.outcome, 'committed')
  assert.equal(result.changedLayerRefs.length, 1)
  const ticket = { ...base, requestId: apply.requestId }
  const job = await call('ps_job', { ...ticket, action: 'status' })
  assert.equal(job.outcome, 'committed')
  assert.equal(job.pixels, plan.pixels)
  assert.equal(job.verified, true)
  const reconciled = await call('ps_job', { ...ticket, action: 'reconcile' })
  assert.equal(reconciled.liveVerified, true)
  assert.equal(reconciled.observedRevision, result.observedRevision)
  const late = await call('ps_job', { ...ticket, action: 'cancel' })
  assert.equal(late.cancelRequested, false)
  assert.equal(late.outcome, 'committed')
  results.push({
    tool: 'ps_job',
    status: job.outcome,
    liveVerified: reconciled.liveVerified,
    lateCancellation: late.cancelRequested,
  })
  const updated = binding(result)
  const after = await call('ps_inspect', updated)
  assert.equal(after.layerCount, before.layerCount + 1)
  assert.equal(after.layers[0].name, layerName)
  assert.equal(after.layers[0].layerRef, result.changedLayerRefs[0])
  const strip = ({ selected, ...l }) => l
  assert.deepEqual(after.layers.slice(1).map(strip), before.layers.map(strip))
  const composite = await image(updated)
  const layer = await image({ ...updated, layerRef: result.changedLayerRefs[0] })
  const expected = Buffer.from(initial),
    mask = Buffer.alloc(initial.length)
  for (const { bounds: b, rgb } of operations.slice(1)) {
    for (let y = b.top; y < b.bottom; y++)
      for (let x = b.left; x < b.right; x++) {
        const i = (1024 * y + x) * 4
        expected.set([...rgb, 255], i)
        mask.set([...rgb, 255], i)
      }
  }
  assert.ok(composite.equals(expected), 'Composite mismatch')
  for (let i = 0; i < layer.length; i += 4) {
    assert.equal(layer[i + 3], mask[i + 3])
    if (mask[i + 3]) assert.equal(layer.readUInt32BE(i), mask.readUInt32BE(i))
  }
  if (checkpoints) {
    await checkpoint(updated, after.layerCount)
    const restoreKey = randomUUID()
    const args = { ...base, workKey, action: 'restore', checkpointId: versions[0].checkpointId, restoreKey }
    const restored = await call('ps_checkpoint', args)
    assert.ok(restored.verified && !restored.opened && restored.sourceUnchanged)
    assert.equal(restored.workKey, restoreKey)
    await reject('ps_checkpoint', args, 'WORK_EXISTS')
    assert.deepEqual(await call('ps_inspect', updated), after)
    await writeFile(join(home, 'restore.json'), JSON.stringify({ workKey, restoreKey, versions }), {
      flag: 'wx',
    })
    results.push({
      tool: 'ps_checkpoint',
      layers: versions.map((v) => v.layers),
      verified: true,
      restored: true,
    })
  }
  const repeat = await call('ps_apply', apply)
  assert.equal(repeat.replayed, true)
  assert.equal(repeat.observedRevision, result.observedRevision)
  await reject('ps_apply', { ...apply, requestId: randomUUID() }, 'PLAN_EXPIRED')
  await reject('ps_apply', { ...apply, planId: randomUUID() }, 'REQUEST_CONFLICT')
  await reject('ps_plan', input, 'STALE_REVISION')
  await reject('ps_document', { ...updated, action: 'close', workKey }, 'PROTECTED')
  assert.deepEqual(await call('ps_inspect', updated), after)
  assert.ok((await image(binding(original))).equals(reference.full))
  results.push({
    action,
    planUnchanged: true,
    operations: result.appliedOps,
    checks: result.checks,
    targetPixels: plan.pixels,
    protectedPixels: 1024 * 1024 - plan.pixels,
    layerCount: after.layerCount,
    initial: sha(initial),
    composite: sha(composite),
    layer: sha(layer),
    repeatedWithoutRepaint: true,
    originalUnchanged: true,
  })
  console.log('Verified complete layer, composite and original. Edited work left open for undo verification.')
}
