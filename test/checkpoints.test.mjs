import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, realpath, mkdtemp, writeFile, readFile, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writePsdBuffer } from 'ag-psd'
import { workspace } from '../adapters/workspace.mjs'
import { toolsFor, parse, ReadError } from '../core/contracts.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'

const white = new Uint8ClampedArray(4194304).fill(255)
const bytes = writePsdBuffer({
  width: 1024,
  height: 1024,
  children: [{ name: 'paper' }],
  imageData: { width: 1024, height: 1024, data: white },
})
const composite = createHash('sha512').update(white).digest('hex')
const sha = createHash('sha256').update(bytes).digest('hex')
async function fixture() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ps-atelier-version-'))
  const data = join(dir, 'plugin')
  await mkdir(data)
  const options = {
    dir,
    data,
    secret: randomBytes(32),
    pair: randomUUID(),
    store: { projectId: 'fixture', readBaseline: async () => bytes },
  }
  const work = await workspace(options)
  const key = randomUUID(),
    sessionId = randomUUID()
  const root = join(dir, 'work-' + key)
  const master = join(data, 'atelier-' + key + '.psd')
  await work.execute({ sessionId, action: 'new', workKey: key }, async () => {
    await writeFile(master, bytes, { flag: 'wx' })
    return [{ name: 'atelier-' + key + '.psd', layers: [{}], work: { key, origin: 'new', paths: 0 } }]
  })
  const args = {
    workKey: key,
    sessionId,
    key: sessionId + ':1',
    version: '1',
    layers: 1,
    origin: 'new',
    paths: 0,
  }
  const at = (id, file) => join(root, 'checkpoint-' + id, file)
  const stage = (id) => join(data, 'stage-' + id + '.psd')
  const call = (action, extra = {}, invoke = assert.fail, signal) =>
    work.checkpoint({ ...args, action, ...extra }, invoke, signal)
  const create = (checkpointId = randomUUID(), change = () => {}, signal) =>
    call(
      'create',
      { checkpointId },
      async (m, s) => {
        assert.equal(s, sessionId)
        assert.equal(m.op, 'checkpoint')
        const reply = { checkpointId, phase: m.phase, composite }
        if (m.phase === 'save') await writeFile(stage(checkpointId), bytes, { flag: 'wx' })
        else assert.equal(m.digest, createHash('sha512').update(bytes).digest('hex'))
        await change(m.phase, reply)
        return reply
      },
      signal
    )
  return { create, call, master, args, options, at, stage, work }
}
test('checkpoint placement and strict action shapes reject paths and mixed bindings', () => {
  const host = mockReader()
  const input = { projectId: 'demo', sessionId: randomUUID(), workKey: randomUUID(), action: 'list' }
  const has = () => toolsFor(host).some((t) => t.name === 'ps_checkpoint')
  assert.ok(!has())
  host.document = assert.fail
  assert.ok(!has())
  host.paint = assert.fail
  host.checkpoint = assert.fail
  assert.ok(has())
  assert.deepEqual(parse('ps_checkpoint', input), input)
  for (const invalid of [
    { path: '../a.psd' },
    { checkpointId: randomUUID() },
    { action: 'create', checkpointId: randomUUID() },
    { action: 'verify', checkpointId: '..' },
    { action: 'restore', restoreKey: input.workKey, checkpointId: randomUUID() },
    { action: 'restore', checkpointId: randomUUID() },
    { action: 'verify', checkpointId: randomUUID(), offset: 0 },
  ]) {
    assert.throws(() => parse('ps_checkpoint', { ...input, ...invalid }), { code: 'INVALID_ARGUMENT' })
  }
})
test('multiple verified versions survive restart, restore to independent files and cannot overwrite an existing key', async () => {
  const f = await fixture()
  const first = (await f.create()).checkpoint,
    second = (await f.create()).checkpoint
  assert.equal(first.sha256, sha)
  assert.equal(second.version, 2)
  assert.deepEqual((await f.call('list')).versions, [second, first])
  const next = await workspace(f.options)
  const restoreKey = randomUUID()
  const restore = { ...f.args, action: 'restore', checkpointId: first.checkpointId, restoreKey }
  const result = await next.checkpoint(restore, assert.fail)
  assert.equal(result.opened, false)
  assert.equal(await next.verify(restoreKey), 'new')
  assert.deepEqual(await readFile(join(f.options.data, 'atelier-' + restoreKey + '.psd')), bytes)
  await assert.rejects(next.checkpoint(restore, assert.fail), { code: 'WORK_EXISTS' })
  await assert.rejects(f.create(first.checkpointId), { code: 'WORK_EXISTS' })
  assert.deepEqual(await readFile(f.master), bytes)
  const marker = join(f.options.dir, 'work-' + restoreKey, 'created.json')
  const record = JSON.parse(await readFile(marker))
  record.restore.retained = 1
  await writeFile(marker, JSON.stringify(record))
  await assert.rejects(next.verify(restoreKey), { code: 'STALE_BINDING' })
  delete record.restore.retained
  record.restore.layers = 2
  await writeFile(marker, JSON.stringify(record))
  await assert.rejects(next.verify(restoreKey), { code: 'STALE_BINDING' })
})
test('a checkpoint cannot claim a path without a new layer or publish one missing from the saved PSD', async () => {
  const f = await fixture()
  const v = (await f.create()).checkpoint
  assert.equal(v.pathDigest, createHash('sha256').update('[]').digest('hex'))
  await assert.rejects(f.call('create', { paths: 1, checkpointId: randomUUID() }), { code: 'STALE_BINDING' })
  const checkpointId = randomUUID()
  const staged = writePsdBuffer({
    width: 1024,
    height: 1024,
    children: [{ name: 'paper' }, { name: 'paint' }],
    imageData: { width: 1024, height: 1024, data: white },
  })
  let saved = false
  await assert.rejects(
    f.call('create', { checkpointId, paths: 1, layers: 2 }, async (msg) => {
      assert.equal(msg.phase, 'save')
      saved = true
      await writeFile(f.stage(checkpointId), staged, { flag: 'wx' })
      return { checkpointId, phase: msg.phase, composite }
    }),
    { code: 'CHECKPOINT_FAILED' }
  )
  assert.equal(saved, true)
  assert.deepEqual((await f.call('list')).versions, [v])
})
test('write failure, lost response, stale source and proof mismatch leave the previous version usable', async () => {
  const f = await fixture()
  const first = (await f.create()).checkpoint
  for (const mode of ['storage', 'drop', 'wrong-id', 'pixels', 'cancel', 'tamper']) {
    const checkpointId = randomUUID()
    const control = new AbortController()
    await assert.rejects(
      f.create(
        checkpointId,
        async (phase, reply) => {
          if (phase === 'save' && mode === 'storage') await mkdir(f.at(checkpointId, 'image.psd'))
          if (phase !== 'reopen') return
          if (mode === 'drop') throw new ReadError('UNAVAILABLE')
          if (mode === 'wrong-id') reply.checkpointId = randomUUID()
          if (mode === 'pixels') reply.composite = '0'.repeat(128)
          if (mode === 'cancel') control.abort()
          if (mode === 'tamper') await writeFile(f.stage(checkpointId), 'truncated')
        },
        control.signal
      )
    )
    await assert.rejects(readFile(f.at(checkpointId, 'complete.json')), { code: 'ENOENT' })
    await assert.rejects(f.call('verify', { checkpointId }), { code: 'CHECKPOINT_INVALID' })
    await assert.rejects(f.call('restore', { checkpointId, restoreKey: randomUUID() }), {
      code: 'CHECKPOINT_INVALID',
    })
  }
  const restarted = await workspace(f.options)
  const list = await restarted.checkpoint({ ...f.args, action: 'list' }, assert.fail)
  assert.deepEqual(list.versions, [first])
  assert.equal(list.incomplete, 6)
  assert.equal((await f.call('verify', { checkpointId: first.checkpointId })).verified, true)
  assert.equal((await f.create()).checkpoint.version, 2)
})
test('malformed marker, altered PSD, wrong pairing or hard link cannot authorize a restore', async () => {
  const f = await fixture()
  for (const mode of ['marker', 'bytes', 'linked', 'scope']) {
    const { checkpointId } = (await f.create()).checkpoint
    const file = f.at(checkpointId, 'image.psd')
    const marker = f.at(checkpointId, 'complete.json')
    if (mode === 'marker') {
      const body = JSON.parse(await readFile(marker))
      body.body.version++
      await writeFile(marker, JSON.stringify(body))
    }
    if (mode === 'bytes') await writeFile(file, 'broken')
    if (mode === 'linked') await link(file, join(f.options.data, checkpointId))
    const work = await workspace({ ...f.options, ...(mode === 'scope' ? { pair: randomUUID() } : {}) })
    await assert.rejects(
      work.checkpoint({ ...f.args, action: 'restore', checkpointId, restoreKey: randomUUID() }, assert.fail),
      { code: 'CHECKPOINT_INVALID' }
    )
  }
})
test('external disk edits prevent publication but do not invalidate an older checkpoint or overwrite human changes', async () => {
  const f = await fixture()
  const { checkpointId } = (await f.create()).checkpoint
  await assert.rejects(
    f.create(randomUUID(), async (phase) => {
      if (phase === 'reopen') await writeFile(f.master, 'external')
    }),
    { code: 'STALE_REVISION' }
  )
  const recovered = await f.call('restore', { checkpointId, restoreKey: randomUUID() })
  assert.ok(recovered.verified)
  assert.equal(await readFile(f.master, 'utf8'), 'external')
})
test('MCP checkpoint creation checks current membership, revision and freeze before any save', async () => {
  const host = mockReader()
  host.document = host.paint = host.checkpoint = assert.fail
  const call = createReader({ host })
  const { projectId, sessionId, documents } = (await call('ps_inspect', {})).data
  const { documentRef, observedRevision } = documents[0]
  const input = {
    action: 'create',
    sessionId,
    projectId,
    documentRef,
    expectedRevision: observedRevision,
    workKey: randomUUID(),
    checkpointId: randomUUID(),
  }
  for (const [change, code] of [
    [{}, 'PROTECTED'],
    [{ expectedRevision: 'a'.repeat(32) }, 'STALE_REVISION'],
    [{ sessionId: randomUUID() }, 'STALE_BINDING'],
  ]) {
    assert.equal((await call('ps_checkpoint', { ...input, ...change })).data.code, code)
  }
  host.status = async () => ({ available: true, transport: { frozen: true } })
  assert.equal((await call('ps_checkpoint', input)).data.code, 'UNKNOWN')
})
test('read-only comparisons require signed PSDs on the same work in increasing order', async () => {
  const f = await fixture()
  const before = randomUUID(),
    after = randomUUID()
  await f.create(before)
  await f.create(after)
  const keys = { workKey: f.args.workKey, before, after }
  const reopened = await workspace(f.options)
  const pair = await reopened.comparison(keys)
  assert.deepEqual(pair.versions, [1, 2])
  assert.equal(pair.before.composite.data.length, 4194304)
  await assert.rejects(reopened.comparison({ ...keys, before: after, after: before }), {
    code: 'INVALID_ARGUMENT',
  })
  await assert.rejects(reopened.comparison({ ...keys, workKey: randomUUID() }), {
    code: 'CHECKPOINT_INVALID',
  })
  await assert.rejects(reopened.comparison(keys, AbortSignal.abort()), { code: 'CANCELLED' })
  const reader = createReader({
    host: {
      backend: 'panel',
      projectId: 'fixture',
      document: assert.fail,
      paint: assert.fail,
      comparison: f.work.comparison,
      status: async () => ({ available: false }),
    },
  })
  const { data: caps } = await reader('ps_capabilities', {})
  assert.ok(caps.tools.find((t) => t.name === 'ps_verify').enabled)
  const input = {
    projectId: 'fixture',
    sessionId: caps.sessionId,
    ...keys,
    regions: [],
    addedLayers: 0,
    addedPaths: 0,
    expect: 'unchanged',
  }
  const result = await reader('ps_verify', input)
  assert.equal(result.data.verdict, 'PASS')
  await writeFile(f.at(after, 'image.psd'), Buffer.from('changed'))
  const invalid = await reader('ps_verify', input)
  assert.equal(invalid.data.verdict, 'INCONCLUSIVE')
  assert.equal(invalid.image, undefined)
  assert.deepEqual(invalid.data.reasons, ['CHECKPOINT_INVALID'])
})
