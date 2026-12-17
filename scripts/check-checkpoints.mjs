// Development-only interruption and recovery checks. The server exposes no
// failure injection option. Input is restricted to a completed local test run.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PNG } from 'pngjs'
import { createBridge } from '../adapters/bridge.mjs'
import { credentials, runtime } from '../adapters/identity.mjs'
import { readSmall } from '../adapters/store.mjs'
import { encode } from '../apps/mcp/server.mjs'
import { createReader } from '../core/reader.mjs'

const [pair, run, mode] = process.argv.slice(2)
assert.match(run, /^codex-[a-zA-Z0-9_-]{6}$/)
assert.ok(
  ['--interrupt', '--audit', '--open', '--continue', '--revise', '--manual', '--candidate'].includes(mode)
)
const home = join(runtime, run)
const load = async (name) => JSON.parse(await readSmall(join(home, name + '.json'), 65536))
const save = (name, data) =>
  writeFile(join(home, name + '.json'), JSON.stringify(data), { flag: 'wx', flush: true })
const { workKey, restoreKey, versions } = await load('restore')
const previous = (await load('checks')).results.find((r) => r.originalUnchanged)
const options = await credentials(pair, 'full', true, true)
assert.equal(options.work.frozen, false)
if (mode === '--interrupt') {
  const normal = options.work.checkpoint
  options.work.checkpoint = (args, invoke, signal) =>
    normal(
      args,
      async (m, s) => {
        const proof = await invoke(m, s)
        // Both PSD copies exist. The application still has no completion marker.
        if (m.phase === 'reopen' && proof.phase === 'reopen') process.exit(88)
        return proof
      },
      signal
    )
}
const host = await createBridge(options)
try {
  const reader = createReader({ host, encode, pixels: 'full' })
  const call = async (name, args = {}, expected) => {
    const { data, image } = await reader(name, args)
    if (expected) {
      assert.equal(data.code, expected, name + ' ' + (data.code ?? data.status))
      return data
    }
    assert.equal(data.status, 'ok', name + ' ' + (data.code ?? ''))
    return image ? createHash('sha256').update(PNG.sync.read(image).data).digest('hex') : data
  }
  let caps
  for (let i = 0; i < 40; i++) {
    caps = await call('ps_capabilities')
    if (caps.available) break
    await delay(350)
  }
  assert.ok(caps.writeEnabled)
  const { sessionId, projectId } = caps,
    base = { sessionId, projectId }
  const bind = (d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
  if (mode === '--open' && previous.nearZeroRejected) {
    const { results } = await load('checks')
    const cases =
      results[0].name === '01 Deep jade'
        ? (await import('./ink-eye.mjs')).inkEye()
        : (await import('./outline-case.mjs')).outlineCases()
    let count = 0
    for (const [i, operations] of cases.entries()) {
      if (operations[1].op !== 'path.stroke') continue
      const { requestId } = await load('stroke-' + i)
      const source = await call('ps_job', { ...base, requestId, action: 'source' })
      assert.deepEqual(source.operations, operations)
      count++
    }
    console.log('Verified saved stroke sources', count)
  }
  const cp = (action, params = {}, expected) =>
    call('ps_checkpoint', { ...base, action, workKey, ...params }, expected)
  const list = await cp('list')
  assert.deepEqual(list.versions, versions)
  for (const v of versions)
    assert.deepEqual((await cp('verify', { checkpointId: v.checkpointId })).checkpoint, v)
  if (mode === '--interrupt') {
    assert.equal(list.incomplete, 0)
    const current = (await call('ps_inspect')).documents.find((d) => d.work?.key === workKey)
    assert.equal(await call('ps_preview', bind(current)), previous.composite)
    const checkpointId = randomUUID()
    await save('interrupted', { checkpointId })
    await cp('create', { ...bind(current), checkpointId })
    throw Error('Fault not reached')
  }
  if (mode === '--audit') {
    assert.equal(list.incomplete, 1)
    const abandoned = await load('interrupted')
    await cp('verify', abandoned, 'CHECKPOINT_INVALID')
    await cp('restore', { ...abandoned, restoreKey: randomUUID() }, 'CHECKPOINT_INVALID')
    const current = (await call('ps_inspect')).documents.find((d) => d.work?.key === workKey)
    assert.equal(await call('ps_preview', bind(current)), previous.composite)
    console.log('Verified two complete PSDs. Refused verification and restoration of partial third PSD.')
  }
  if (mode === '--open' || mode === '--continue' || mode === '--revise') {
    const open = async (key, v, hash) => {
      const doc = await call('ps_document', { ...base, action: 'open', workKey: key })
      const b = bind(doc)
      const details = await call('ps_inspect', b)
      assert.equal(details.layerCount, v.layers)
      assert.equal(details.work.paths, v.paths)
      assert.equal(details.profile, v.profile)
      assert.equal(await call('ps_preview', b), hash)
      if (v.version === 2)
        assert.equal(await call('ps_preview', { ...b, layerRef: details.layers[0].layerRef }), previous.layer)
      console.log('Opened independent work', v.version, v.layers, 'layers', v.paths, 'paths', hash)
      return { ...b, workKey: key }
    }
    if (mode === '--revise') {
      // Recover the original recipe across sessions, change only its tail,
      // and render at the original coordinates on a fresh blank restoration.
      const { editTail, outlineCases } = await import('./outline-case.mjs')
      const { results } = await load('checks')
      assert.ok(previous.nearZeroRejected && versions[1].layers === 1 && versions[1].paths === 0)
      const source = await call('ps_job', {
        ...base,
        action: 'source',
        requestId: (await load('stroke-0')).requestId,
      })
      assert.deepEqual(source.operations, outlineCases()[0])
      const operations = editTail(source.operations)
      operations[1].keep = false
      assert.deepEqual(operations[1].center, source.operations[1].center)
      const key = randomUUID(),
        requestId = randomUUID(),
        checkpointId = randomUUID()
      await save('revision', { key, requestId, checkpointId })
      await cp('restore', { checkpointId: versions[1].checkpointId, restoreKey: key })
      const target = await open(key, versions[1], previous.initial)
      const plan = await call('ps_plan', { ...target, operations })
      assert.equal(plan.retainedPaths, 0)
      const next = await call('ps_apply', { ...target, planId: plan.planId, requestId })
      const b = bind(next)
      const info = await call('ps_inspect', b)
      assert.ok(info.layerCount === 2 && info.work.paths === 0)
      const { data, image } = await reader('ps_preview', { ...b, layerRef: info.layers[0].layerRef })
      assert.equal(data.status, 'ok')
      const rgba = PNG.sync.read(image).data,
        shift = 192 * 4096
      assert.ok(rgba.subarray(rgba.length - shift).every((n) => !n))
      const aligned = Buffer.alloc(rgba.length)
      rgba.copy(aligned, shift)
      assert.equal(createHash('sha256').update(aligned).digest('hex'), results[1].layer)
      const { checkpoint } = await cp('create', { ...b, workKey: key, checkpointId })
      assert.equal(checkpoint.paths, 0)
      assert.deepEqual((await cp('verify', { workKey: key, checkpointId })).checkpoint, checkpoint)
      console.log(
        'Revised original position from source, matched all aligned pixels, no temporary path left',
        key
      )
    } else if (mode === '--open') {
      const first = randomUUID()
      await cp('restore', { checkpointId: versions[1].checkpointId, restoreKey: first })
      const initial = await open(first, versions[1], previous.initial)
      await call('ps_document', { ...initial, action: 'close' })
      const saved = await open(restoreKey, versions[0], previous.composite)
      await call('ps_document', { ...saved, action: 'close' })
    } else {
      const target = await open(restoreKey, versions[0], previous.composite)
      const operations = [
        { op: 'layer.create', name: 'T16 continuation', position: 'top' },
        {
          op: 'pixel.fillRect',
          target: 'created',
          bounds: { left: 228, top: 200, right: 252, bottom: 224 },
          rgb: [38, 175, 123],
        },
      ]
      const plan = await call('ps_plan', { ...target, operations })
      const next = await call('ps_apply', { ...target, planId: plan.planId, requestId: randomUUID() })
      const b = bind(next)
      const info = await call('ps_inspect', b)
      assert.equal(info.layerCount, versions[0].layers + 1)
      assert.equal(info.work.batches, 1)
      assert.equal(info.work.restoredLayers, 1)
      const digest = await call('ps_preview', b)
      assert.notEqual(digest, previous.composite)
      const { checkpoint } = await cp('create', { ...b, workKey: restoreKey, checkpointId: randomUUID() })
      assert.equal(checkpoint.layers, info.layerCount)
      await save('continued', { ...b, checkpoint, digest })
      console.log('New work editable, previous layers protected', checkpoint.layers, digest)
    }
  }
  if (mode === '--candidate') {
    const { checkpoint, digest } = await load('continued')
    const { key, sha256 } = await load('candidate')
    const last = (await cp('verify', { workKey: restoreKey, checkpointId: checkpoint.checkpointId }))
      .checkpoint
    assert.equal(last.sha256, sha256)
    const doc = await call('ps_document', { ...base, action: 'open', workKey: key })
    const b = bind(doc)
    const info = await call('ps_inspect', b)
    assert.equal(info.layers[0].name, 'T16 continuation')
    assert.equal(info.layerCount, checkpoint.layers)
    assert.equal(info.work.paths, checkpoint.paths)
    assert.equal(await call('ps_preview', b), digest)
    await call('ps_document', { ...b, action: 'close', workKey: key })
    console.log(
      'Confirmed candidate matches the exact checkpoint before the external edit',
      info.layerCount,
      digest
    )
  }
  if (mode === '--manual') {
    const last = await load('continued')
    const stale = {
      ...base,
      documentRef: last.documentRef,
      expectedRevision: last.expectedRevision,
      workKey: restoreKey,
    }
    await call('ps_inspect', {}, 'STALE_REVISION')
    await cp('create', { ...stale, checkpointId: randomUUID() }, 'STALE_REVISION')
    await call('ps_document', { ...stale, action: 'close' }, 'STALE_REVISION')
    const key = randomUUID()
    const result = await cp('restore', {
      workKey: restoreKey,
      checkpointId: last.checkpoint.checkpointId,
      restoreKey: key,
    })
    assert.ok(result.verified && !result.opened)
    await call('ps_inspect', {}, 'STALE_REVISION')
    await save('candidate', { key, sha256: result.checkpoint.sha256 })
    console.log('Rejected stale inspection, save and close. Recovered an independent candidate', key)
  }
} finally {
  await host.close()
}
