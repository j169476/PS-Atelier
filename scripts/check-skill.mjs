// Local Codex discovery and MCP replay only. No model requests or permanent installation.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, copyFile, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const base = 'ps-workbench'
const split = 'ps-trace-layers'
const folder = (root, name = base) => join(root, 'skills', name)
export async function stageSkill(root, home) {
  await mkdir(folder(home, split), { recursive: true })
  await copyFile(join(folder(root, split), 'SKILL.md'), join(folder(home, split), 'SKILL.md'))
  await mkdir(folder(home), { recursive: true })
  for (const file of ['SKILL.md', 'recovery.md', 'brush-selection.md', 'operations.md'])
    await copyFile(join(folder(root), file), join(folder(home), file))
}
export async function checkDiscovery(rpc, home, name = base) {
  const response = await rpc('skills/list', { cwds: [home], forceReload: true })
  const skills = response.data.flatMap((d) => d.skills).filter((s) => s.name === name)
  assert.equal(skills.length, 1)
  const item = skills[0]
  assert.equal(item.enabled, true)
  assert.equal(await realpath(item.path), await realpath(join(folder(home, name), 'SKILL.md')))
  const source = await readFile(item.path, 'utf8')
  assert.ok(source.includes(item.description))
  console.log('Codex discovered', item.name, item.scope)
  return { skill: name, enabled: item.enabled }
}

// Scripted traces exercise the installed client's transport and actual tool
// contract. They do not measure a model's likelihood of selecting the skill.
export async function checkSkill({ trace, caps, documents, results, call, base, paint, reference, home }) {
  const binding = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  const bounds = { left: 116, top: 420, right: 148, bottom: 436 }
  if (caps.backend === 'mock') {
    assert.equal(documents.length, 2)
    assert.equal(documents[0].name, documents[1].name)
    assert.notEqual(documents[0].documentRef, documents[1].documentRef)
    assert.deepEqual(trace, ['ps_capabilities', 'ps_inspect'])
    results.push({ scenario: 'ambiguous-name', calls: [...trace] })
    // A separate, explicitly disambiguated inspection.
    const b = binding(documents[1])
    const info = await call('ps_inspect', b)
    assert.equal(info.layerCount, 5)
    const count = trace.length
    assert.deepEqual(trace.slice(2), ['ps_inspect'])
    results.push({ scenario: 'layers', count: info.layerCount })
    if (caps.pixels === 'none') {
      assert.equal(caps.tools.find((t) => t.name === 'ps_preview').enabled, false)
      assert.equal(trace.length, count)
      results.push({ scenario: 'no-pixel-permission', calls: [...trace], images: 0 })
    } else {
      const crop = await call('ps_preview', { ...b, bounds, scale: 0.5 })
      assert.deepEqual(crop.pixelToDocument, { originX: 116, originY: 420, step: 2 })
      assert.deepEqual([crop.rgba.width, crop.rgba.height], [16, 8])
      results.push({ scenario: 'disambiguated-crop', calls: [...trace], transform: crop.pixelToDocument })
    }
    return
  }
  assert.ok(caps.photoshopConnected && documents.length === 1 && !documents[0].work)
  const source = binding(documents[0])
  const before = await call('ps_inspect', source)
  assert.equal(before.layerCount, 18)
  if (!paint) {
    assert.equal(caps.writeEnabled, false)
    assert.ok(trace.every((t) => ['ps_inspect', 'ps_capabilities'].includes(t)))
    results.push({ scenario: 'read-only', calls: [...trace], layers: before.layerCount })
    return
  }
  assert.ok(caps.backend === 'panel' && caps.writeEnabled && caps.pixels === 'full' && !caps.transport.frozen)
  const workKey = randomUUID(),
    requestId = randomUUID(),
    checkpointId = randomUUID(),
    restoreKey = randomUUID()
  const save = (name, data) =>
    writeFile(join(home, name + '.json'), JSON.stringify(data), { flag: 'wx', flush: true })
  await save('skill-run', { workKey, requestId, checkpointId, restoreKey })
  const copy = await call('ps_document', { ...source, action: 'copy', workKey })
  console.log('Skill test copy', home, workKey)
  const target = binding(copy)
  const initial = await call('ps_inspect', target)
  assert.ok(initial.work.active && initial.work.key === workKey && initial.layerCount === 18)
  const crop = await call('ps_preview', { ...target, bounds, scale: 0.5 })
  const { originX, originY, step } = crop.pixelToDocument
  // A local highlight at sample (2,1), four samples wide, three document pixels high.
  const left = originX + step * 2,
    top = originY + step
  const area = { left, top, right: left + 4 * step, bottom: top + 3 }
  assert.deepEqual(area, { left: 120, top: 422, right: 128, bottom: 425 })
  assert.deepEqual([...crop.rgba.data.subarray(72, 76)], [239, 169, 151, 255])
  const operations = [
    { op: 'layer.create', position: 'top', name: 'T17 highlight' },
    { op: 'pixel.fillRect', target: 'created', bounds: area, rgb: [255, 255, 255] },
  ]
  const plan = await call('ps_plan', { ...target, workKey, operations })
  assert.deepEqual(plan.bounds, area)
  assert.equal(plan.pixels, 24)
  assert.ok(plan.existingLayersProtected && plan.autosave === false)
  const apply = { ...target, workKey, requestId, planId: plan.planId }
  await save('apply', apply)
  // Discard the successful return here. Derive the result only from status
  // and fresh inspection. The process-interruption test is check-jobs.mjs.
  await call('ps_apply', apply)
  const current = await call('ps_capabilities')
  const session = { projectId: current.projectId, sessionId: current.sessionId }
  const job = await call('ps_job', { ...session, requestId, action: 'status' })
  assert.ok(job.verified && job.outcome === 'committed' && !job.frozen && job.workKey === workKey)
  const updated = (await call('ps_inspect')).documents.find((d) => d.work?.key === workKey)
  const after = { ...binding(updated), ...session }
  const layers = await call('ps_inspect', after)
  assert.equal(layers.layerCount, 19)
  assert.equal(layers.layers[0].name, operations[0].name)
  const stable = ({ selected, ...l }) => l
  assert.deepEqual(layers.layers.slice(1).map(stable), initial.layers.map(stable))
  const raw = await call('ps_preview', { ...after, bounds, layerRef: layers.layers[0].layerRef })
  const expected = Buffer.from(reference.full)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 32; x++) {
      const active = x >= 4 && x < 12 && y >= 2 && y < 5
      assert.equal(raw.rgba.data.readUInt32BE(4 * (y * 32 + x)), active ? 0xffffffff : 0)
      if (active) {
        const offset = 4 * ((y + 420) * 1024 + x + 116)
        assert.notEqual(expected.readUInt32BE(offset), 0xffffffff)
        expected.writeUInt32BE(0xffffffff, offset)
      }
    }
  const actual = (await call('ps_preview', after)).rgba.data
  assert.ok(actual.equals(expected))
  assert.ok((await call('ps_preview', source)).rgba.data.equals(reference.full))
  const cp = { ...session, workKey, checkpointId }
  const saved = await call('ps_checkpoint', { ...after, ...cp, action: 'create' })
  const verified = await call('ps_checkpoint', { ...cp, action: 'verify' })
  assert.ok(verified.verified)
  assert.deepEqual(saved.checkpoint, verified.checkpoint)
  const restored = await call('ps_checkpoint', { ...cp, action: 'restore', restoreKey })
  assert.ok(restored.verified && !restored.opened && restored.sourceUnchanged)
  assert.equal(trace.filter((t) => t === 'ps_apply').length, 1)
  assert.equal(
    caps.tools.some((t) => t.name === 'ps_export'),
    false
  )
  results.push({
    scenario: 'highlight-and-recover',
    calls: [...trace],
    area,
    changedPixels: 24,
    protectedPixels: 1048576 - 24,
    applies: 1,
    outcome: job.outcome,
    layers: layers.layerCount,
    paths: layers.work.paths,
    composite: createHash('sha256').update(actual).digest('hex'),
    checkpointSha256: verified.checkpoint.sha256,
    restoredClosed: true,
    exportedPNG: false,
  })
  console.log('Verified 24 changed pixels, one paint, recovered receipt, PSD and closed restore.')
}
