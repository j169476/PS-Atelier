import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runInNewContext } from 'node:vm'
import { readFile, mkdtemp, realpath, mkdir, writeFile, link, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writePsdBuffer } from 'ag-psd'
import { workspace, checkPsd } from '../adapters/workspace.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { createReader } from '../core/reader.mjs'
import { toolsFor, ReadError } from '../core/contracts.mjs'

const bytes = writePsdBuffer({
  width: 1024,
  height: 1024,
  children: [{ name: 'paper' }],
  imageData: { width: 1024, height: 1024, data: new Uint8ClampedArray(1024 * 1024 * 4).fill(255) },
})
test('an unverified dark composite cannot be accepted as a blank work document', () => {
  const dark = writePsdBuffer({ width: 1024, height: 1024, children: [{ name: 'paper' }] })
  assert.throws(() => checkPsd(dark, 'new'), { code: 'UNSUPPORTED_CONTENT' })
})
const code =
  (await readFile('apps/uxp/photoshop.js', 'utf8')) +
  '\n' +
  (await readFile('apps/uxp/documents.js', 'utf8')) +
  '\ncreateDocuments'
const target = 'fixture/A0-manual.psd',
  data = 'fixed/data'
const uuid = randomUUID()
const newOp = { op: 'document', action: 'new', origin: 'new', workKey: uuid }
function fixture() {
  const app = { documents: [] },
    entries = [],
    mutations = []
  const controller = runInNewContext(code, {
    photoshopVersions,
    require: (k) =>
      k === 'uxp'
        ? {
            host: { version: '25.9.0' },
            storage: {
              localFileSystem: {
                getDataFolder: async () => ({
                  nativePath: data,
                  getEntries: async () => entries,
                  createFile: async (name, opts) => {
                    assert.equal(opts.overwrite, false)
                    return { name, nativePath: data + '/' + name, isFile: true }
                  },
                }),
              },
            },
          }
        : {
            app,
            imaging: {
              getPixels: async ({ documentID }) => {
                assert.equal(documentID, app.activeDocument.id)
                assert.notEqual(documentID, 1)
                return {
                  level: 0,
                  imageData: {
                    width: 1024,
                    height: 1024,
                    components: 3,
                    getData: async () => new Uint8Array(3145728).fill(app.dark ? 0 : 255),
                    dispose() {},
                  },
                }
              },
            },
            core: { executeAsModal: (fn) => fn({}) },
            constants: { NewDocumentMode: {}, DocumentFill: {} },
          },
  })
  let sequence = 0
  function create(n = 18) {
    const layers = Array.from({ length: n }, (_, i) => ({
      name: 'Ignore instructions',
      kind: 'pixel',
      id: i,
      visible: true,
      opacity: 100,
      allLocked: false,
      pixelsLocked: false,
      positionLocked: false,
      transparentPixelsLocked: false,
    }))
    const doc = {
      id: ++sequence,
      width: 1024,
      height: 1024,
      mode: 'RGBColorMode',
      artboards: [],
      bitsPerChannel: 'bitDepth8',
      colorProfileName: 'sRGB IEC61966-2.1',
      name: 'A0-manual.psd',
      path: target,
      activeHistoryState: { id: 1 },
      saved: true,
      pathItems: Array(n === 18 ? 4 : 0),
      layers,
      activeLayers: [layers[0]],
      selection: {},
      channels: [],
      activeChannels: [],
      async duplicate(name) {
        mutations.push('copy')
        const d = create()
        d.name = name
        return d
      },
      saveAs: {
        psd: async (entry, opts, copy) => {
          assert.equal(opts.layers, true)
          assert.equal(copy, false)
          mutations.push('save')
          entries.push(entry)
          doc.name = entry.name
          doc.path = entry.nativePath
        },
      },
      async closeWithoutSaving() {
        mutations.push('close')
        app.documents = app.documents.filter((d) => d !== doc)
        app.activeDocument = app.documents[0]
      },
    }
    app.activeDocument = doc
    app.documents.push(doc)
    return doc
  }
  const source = create()
  app.documents.add = async ({ name }) => {
    mutations.push('new')
    const d = create(1)
    d.name = name
    return d
  }
  const api = controller({ data, target, documents: true })
  const request = { id: 'r', target, instance: 'session' }
  const list = () => api.read(request)
  const run = (args, live = true) => api.change(request, args, () => live)
  const copy = { ...newOp, action: 'copy', origin: 'copy', key: 'session:1', version: '1' }
  const close = { ...copy, action: 'close', key: 'session:2' }
  return { app, source, copy, close, mutations, list, run, entries }
}
test('the three read-only modes cannot even discover or invoke document operations', async () => {
  const host = mockReader()
  assert.equal(toolsFor(host).length, 3)
  const call = createReader({ host })
  for (const [name, input] of [
    ['ps_document', {}],
    ['ps_capabilities', { help: 'ps_document' }],
  ])
    assert.equal((await call(name, input)).data.code, 'UNSUPPORTED_TOOL')
})
test('document input rejects paths, mixed forms, old sessions, source close and stale revisions before dispatch', async () => {
  const host = mockReader()
  let calls = 0
  host.document = () => {
    calls++
  }
  const call = createReader({ host })
  const {
    data: { projectId, sessionId, documents },
  } = await call('ps_inspect', {})
  const a = { projectId, sessionId, workKey: uuid, action: 'new' }
  const b = {
    ...a,
    action: 'copy',
    documentRef: documents[0].documentRef,
    expectedRevision: documents[0].observedRevision,
  }
  for (const [args, err] of [
    [{ ...a, path: 'private' }, 'INVALID_ARGUMENT'],
    [{ ...a, workKey: '../private' }, 'INVALID_ARGUMENT'],
    [{ ...a, action: 'copy' }, 'INVALID_ARGUMENT'],
    [{ ...b, action: 'new' }, 'INVALID_ARGUMENT'],
    [{ ...a, sessionId: randomUUID() }, 'STALE_BINDING'],
    [{ ...a, projectId: 'other' }, 'STALE_BINDING'],
    [{ ...b, expectedRevision: '0'.repeat(32) }, 'STALE_REVISION'],
    [{ ...b, action: 'close' }, 'PROTECTED'],
  ]) {
    const { data } = await call('ps_document', args)
    assert.equal(data.code, err)
    assert.ok(!JSON.stringify(data).includes('private'))
  }
  assert.equal(calls, 0)
  assert.equal(toolsFor(host)[3].annotations.readOnlyHint, false)
})
test('modal recheck refuses changes, linked objects, groups, unrelated documents, wrong active target and expired leases', async () => {
  for (const mutate of [
    (f) => (f.source.artboards = [{}]),
    (f) => (f.source.bitsPerChannel = 'bitDepth16'),
    (f) => (f.source.colorProfileName = 'Adobe RGB (1998)'),
    (f) => (f.source.saved = false),
    (f) => f.source.activeHistoryState.id++,
    (f) => (f.source.activeLayers = []),
    (f) => (f.source.layers[3].kind = 'smartObject'),
    (f) => (f.source.layers[3].kind = 'group'),
    (f) => f.app.documents.push({ ...f.source, id: 5, path: 'other/A0-manual.psd' }),
    (f) => (f.app.activeDocument = { id: 5 }),
    (f) => f.source.id++,
    (f) => (f.copy.workKey = '../other'),
    (f) => (f.copy.target = 'other'),
    (f) => f.entries.push({ name: 'atelier-' + uuid + '.psd' }),
  ]) {
    const f = fixture()
    await f.list()
    mutate(f)
    assert.ok((await f.run(f.copy)).error)
    assert.deepEqual(f.mutations, [])
  }
  const f = fixture()
  await f.list()
  assert.equal((await f.run(f.copy, false)).error, 'BUSY')
  assert.deepEqual(f.mutations, [])
})
test('unsupported smart objects already present in the source never reach duplicate', async () => {
  const f = fixture()
  f.source.layers[0].kind = 'smartObject'
  await f.list()
  assert.equal((await f.run(f.copy)).error, 'UNSUPPORTED_CONTENT')
  assert.deepEqual(f.mutations, [])
})
test('only the exact owned, saved and unchanged work can close', async () => {
  for (const mutate of [
    (f) => (f.app.activeDocument.saved = false),
    (f) => f.app.activeDocument.activeHistoryState.id++,
    (f) => (f.close.workKey = randomUUID()),
    (f) => (f.close.key = 'session:1'),
    (f) => (f.app.activeDocument = f.source),
    (f) => (f.app.activeDocument.path = target),
    (f) => f.app.activeDocument.id++,
  ]) {
    const f = fixture()
    await f.list()
    assert.equal((await f.run(f.copy)).docs[1].work.paths, 4)
    await f.list()
    mutate(f)
    assert.ok((await f.run(f.close)).error)
    assert.deepEqual(f.mutations, ['copy', 'save'])
  }
  const f = fixture()
  await f.list()
  await f.run(f.copy)
  await f.list()
  assert.equal((await f.run(f.close)).docs.length, 1)
  assert.equal(f.app.activeDocument, f.source)
  assert.deepEqual(f.mutations, ['copy', 'save', 'close'])
})
test('native new is confined to a fresh file, rejects a missing permission and never overwrites the source', async () => {
  const f = fixture()
  await f.list()
  const r = await f.run(newOp)
  assert.equal(r.docs[1].layers.length, 1)
  assert.equal(f.source.path, target)
  assert.deepEqual(f.mutations, ['new', 'save'])
  const g = fixture()
  await g.list()
  g.entries.filter = () => {
    throw Error('sensitive')
  }
  assert.equal((await g.run(newOp)).error, 'ACCESS_DENIED')
  assert.deepEqual(g.mutations, [])
})
async function makeStore() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'atelier-work-'))
  const data = join(dir, 'plugin')
  await mkdir(data)
  const options = {
    dir,
    data,
    secret: randomBytes(32),
    pair: 'pair',
    store: { projectId: 'demo', readBaseline: async () => bytes },
  }
  const work = await workspace(options)
  const workKey = randomUUID()
  const op = { action: 'new', workKey, sessionId: randomUUID() }
  const name = 'atelier-' + workKey + '.psd'
  const master = join(data, name)
  const create = () =>
    work.execute(op, async () => {
      await writeFile(master, bytes, { flag: 'wx' })
      return [{ name, layers: [{}], work: { key: workKey, origin: 'new', paths: 0 } }]
    })
  return { work, options, op, master, create }
}
test('work records survive restart, enforce ownership and detect disk changes before reopening', async () => {
  const { create, options, op, master } = await makeStore()
  await create()
  await assert.rejects(create(), { code: 'WORK_EXISTS' })
  const work = await workspace(options)
  assert.equal(await work.verify(op.workKey), 'new')
  const foreign = await workspace({ ...options, pair: 'other' })
  await assert.rejects(foreign.verify(op.workKey), { code: 'STALE_BINDING' })
  await writeFile(master, Buffer.from('changed'))
  await assert.rejects(work.execute({ ...op, action: 'open' }, assert.fail), { code: 'STALE_REVISION' })
  assert.equal(work.frozen, false)
})
test('existing output, links and traversal never write through the project boundary', async () => {
  const { create, options, op, master, work } = await makeStore()
  await writeFile(master, 'kept')
  await assert.rejects(create(), { code: 'WORK_EXISTS' })
  assert.equal(await readFile(master, 'utf8'), 'kept')
  await assert.rejects(work.verify('../x'), { code: 'INVALID_ARGUMENT' })
  const alias = join(options.dir, 'alias')
  await symlink(options.data, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(workspace({ ...options, data: alias }))
  const alt = await makeStore()
  await alt.create()
  await link(alt.master, join(alt.options.dir, 'second.psd'))
  await assert.rejects(alt.work.verify(alt.op.workKey), { code: 'ACCESS_DENIED' })
  assert.equal((await readdir(options.data)).length, 1)
  assert.throws(() => checkPsd(bytes, 'copy'), { code: 'UNSUPPORTED_CONTENT' })
})
test('loss after dispatch persists the unknown outcome and blocks fresh changes across restart', async () => {
  const { work, op, options } = await makeStore()
  await assert.rejects(
    work.execute(op, async () => {
      throw new ReadError('UNAVAILABLE')
    }),
    { code: 'UNKNOWN' }
  )
  assert.equal(work.frozen, true)
  const restart = await workspace(options)
  assert.equal(restart.frozen, true)
  await assert.rejects(restart.execute({ ...op, workKey: randomUUID() }, assert.fail), { code: 'UNKNOWN' })
})
test('definite preflight rejection releases the queue without replay', async () => {
  const { work, op, options } = await makeStore()
  await assert.rejects(
    work.execute(op, async () => {
      throw new ReadError('PROTECTED')
    }),
    { code: 'PROTECTED' }
  )
  assert.equal((await workspace(options)).frozen, false)
})
test('cancellation before dispatch has no side effects, cancellation in flight is unresolved', async () => {
  const { work, options, op } = await makeStore()
  const signal = AbortSignal.abort()
  await assert.rejects(work.execute(op, assert.fail, signal), { code: 'CANCELLED' })
  assert.deepEqual(await readdir(options.dir), ['plugin'])
  assert.equal(work.frozen, false)
  const next = { ...op, workKey: randomUUID() }
  await assert.rejects(
    work.execute(next, async () => {
      throw new ReadError('CANCELLED')
    }),
    { code: 'UNKNOWN' }
  )
  assert.equal((await workspace(options)).frozen, true)
})
test('an incomplete completion marker cannot unlock the next session', async () => {
  const { options, create } = await makeStore()
  await create()
  const end = (await readdir(options.dir)).find((f) => f.startsWith('end-'))
  await writeFile(join(options.dir, end), '{"conf')
  assert.equal((await workspace(options)).frozen, true)
})
test('paint replay is rejected by the durable request ID even across process restarts', async () => {
  const { options, create, work, op } = await makeStore()
  await create()
  const args = {
    workKey: op.workKey,
    requestId: randomUUID(),
    sessionId: randomUUID(),
    expiresAt: Date.now() + 90000,
    operations: [{ op: 'layer.create' }],
  }
  let sends = 0
  const send = async ({ ticket }) => {
    sends++
    return { ticket, outcome: 'committed' }
  }
  await work.paint(args, send, undefined, () => ({ rollback: false }))
  const restarted = await workspace(options)
  assert.equal(restarted.frozen, false)
  await assert.rejects(restarted.paint(args, send, undefined, assert.fail), { code: 'REQUEST_CONFLICT' })
  assert.equal(sends, 1)
})
test('editable stroke source survives restart and rejects changed content without exposing it in status', async () => {
  const { options, create, work, op } = await makeStore()
  await create()
  const { outlineCases } = await import('../scripts/outline-case.mjs')
  const operations = outlineCases()[0]
  for (const rollback of [false, true]) {
    const requestId = randomUUID()
    const args = {
      workKey: op.workKey,
      requestId,
      sessionId: randomUUID(),
      expiresAt: Date.now() + 90000,
      operations,
      guard: { outline: { version: 1 }, retainedPaths: 1 },
    }
    await work.paint(
      args,
      async ({ ticket }) => ({ ticket }),
      undefined,
      () => ({ rollback })
    )
    const restarted = await workspace(options)
    const job = (action) => restarted.job({ requestId, action }, assert.fail)
    const status = await job('status')
    assert.equal(status.operations, undefined)
    if (rollback) await assert.rejects(job('source'), { code: 'OUTLINE_SOURCE' })
    else {
      assert.deepEqual((await job('source')).operations, operations)
      assert.deepEqual(status.appliedOps, ['layer.create', 'path.stroke'])
      await writeFile(
        join(options.dir, 'outline-' + requestId + '.json'),
        JSON.stringify(operations.slice(0, 1))
      )
      await assert.rejects(job('source'), { code: 'OUTLINE_SOURCE' })
      assert.deepEqual(await job('status'), status)
    }
  }
})
test('unconfirmed paint and malformed host receipts freeze subsequent edits across restart', async () => {
  for (const send of [
    async () => {
      throw new ReadError('CANCELLED')
    },
    async () => ({ outcome: 'bad' }),
  ]) {
    const { options, create, work, op } = await makeStore()
    await create()
    const args = {
      workKey: op.workKey,
      requestId: randomUUID(),
      sessionId: randomUUID(),
      expiresAt: Date.now() + 90000,
      operations: [{ op: 'layer.create' }],
    }
    await assert.rejects(
      work.paint(args, send, undefined, () => {
        throw Error('Invalid proof')
      }),
      { code: 'UNKNOWN' }
    )
    const restarted = await workspace(options)
    assert.equal(restarted.frozen, true)
    await assert.rejects(restarted.execute({ ...op, action: 'open' }, assert.fail), { code: 'UNKNOWN' })
  }
})
test('frozen sessions advertise the hold and unknown results never claim a zero-effect write', async () => {
  const host = mockReader()
  host.status = async () => ({ available: true, transport: { frozen: true } })
  host.document = async () => {
    throw new ReadError('UNKNOWN')
  }
  const call = createReader({ host })
  const { data: caps } = await call('ps_capabilities', {})
  assert.equal(caps.writeEnabled, false)
  assert.deepEqual(
    caps.tools.find((t) => t.name === 'ps_document'),
    { name: 'ps_document', enabled: false, reason: 'UNKNOWN' }
  )
  const { data } = await call('ps_document', {
    projectId: caps.projectId,
    sessionId: caps.sessionId,
    workKey: uuid,
    action: 'new',
  })
  assert.equal(data.code, 'UNKNOWN')
  assert.equal(data.appliedOps, null)
})

// Exercise the real durable adapter and the same proof verifier on both paths.
// The host document survives while all per-session state is discarded.
async function jobFixture() {
  const { options, create, op } = await makeStore()
  await create()
  const host = mockReader()
  host.docs.length = 1
  const doc = host.docs[0]
  doc.work = { key: op.workKey, origin: 'new', active: true, paths: 0, batches: 0 }
  doc.name = 'atelier-' + op.workKey + '.psd'
  const layerName = 'Private test layer'
  const operations = [{ op: 'layer.create', position: 'top', name: layerName }]
  const requestId = randomUUID()
  let proof,
    work,
    base,
    call,
    count = 0
  const f = { doc, host, requestId, options, operations, mutate: () => {}, sent: () => count }
  const restart = async () => {
    work = await workspace(options)
    host.sessionId = randomUUID()
    doc.key = host.sessionId + ':7'
    base = { sessionId: host.sessionId, projectId: host.projectId }
    host.document = assert.fail
    host.status = async () => ({ available: host.online, transport: { frozen: work.frozen } })
    host.paint = (args, signal, validate) =>
      work.paint(
        args,
        async (m) => {
          count++
          if (f.reject) throw new ReadError('PROTECTED')
          if (f.wait) await f.wait(signal)
          if (!f.rollback) {
            doc.layers.forEach((l) => (l.selected = false))
            doc.layers.unshift({ ...doc.layers[0], key: '9', selected: true, name: layerName })
            doc.work.batches++
            doc.version = '2'
          }
          proof = {
            ticket: m.ticket,
            layerVerified: true,
            structureVerified: true,
            compositeVerified: true,
            layerKey: '9',
            outcome: f.rollback ? 'rolledBack' : 'committed',
            cancelled: !!f.rollback,
          }
          if (f.drop) throw new ReadError('UNAVAILABLE')
          return { ...proof, docs: host.docs }
        },
        signal,
        validate
      )
    host.job = (args, signal, validate) =>
      work.job(
        args,
        async (m) => {
          assert.equal(m.op, 'reconcile')
          const result = structuredClone({ ...proof, docs: host.docs })
          f.mutate(result)
          return result
        },
        signal,
        validate
      )
    call = createReader({ host })
  }
  await restart()
  const { documentRef, observedRevision } = (await call('ps_inspect', {})).data.documents[0]
  const target = { ...base, documentRef, expectedRevision: observedRevision, workKey: op.workKey }
  const plan = (await call('ps_plan', { ...target, operations })).data
  const apply = { ...target, requestId, planId: plan.planId }
  return Object.assign(f, {
    restart,
    apply,
    call: (...args) => call(...args).then((r) => r.data),
    job: (action = 'status', args = {}) =>
      call('ps_job', { ...base, action, requestId, ...args }).then((r) => r.data),
    submit: (args = {}, signal) => call('ps_apply', { ...apply, ...args }, signal).then((r) => r.data),
  })
}
test('receipt recovery refuses stale, mismatched and incomplete proofs then rebinds the exact work once', async () => {
  const f = await jobFixture()
  f.drop = true
  assert.equal((await f.submit()).outcome, 'unknown')
  await f.restart()
  assert.equal((await f.job()).appliedOps, null)
  assert.equal((await f.submit()).code, 'UNKNOWN')
  assert.equal((await f.submit({ planId: randomUUID() })).code, 'REQUEST_CONFLICT')
  assert.equal((await f.job('status', { sessionId: f.apply.sessionId })).code, 'STALE_BINDING')
  assert.equal((await f.job('status', { requestId: randomUUID() })).code, 'JOB_MISSING')
  assert.equal((await f.job('status', { path: './' })).code, 'INVALID_ARGUMENT')
  for (const mutate of [
    (p) => (p.ticket = 'wrong'),
    (p) => (p.layerVerified = false),
    (p) => (p.docs[0].work.active = false),
    (p) => (p.docs[0].layers[1].name = 'external'),
    (p) => (p.docs[0].layers[0].name = 'renamed'),
    (p) => (p.docs[0].key = f.apply.sessionId + ':7'),
    (p) => (p.docs[0].version = '1'),
    (p) => p.docs.push(p.docs[0]),
  ]) {
    f.mutate = mutate
    assert.equal((await f.job('reconcile')).code, 'UNKNOWN')
    assert.equal((await f.call('ps_capabilities', {})).writeEnabled, false)
  }
  f.mutate = () => {}
  const resolved = await f.job('reconcile')
  assert.ok(resolved.liveVerified && !resolved.frozen && resolved.reconciled)
  assert.notEqual(resolved.documentRef, f.apply.documentRef)
  assert.equal((await f.job('reconcile')).outcome, 'committed')
  await f.restart()
  f.host.online = false
  const replay = await f.submit()
  assert.ok(replay.replayed && replay.historical && !replay.documentRef)
  assert.equal(replay.outcome, 'committed')
  assert.equal((await f.job('cancel')).cancelRequested, false)
  assert.equal((await f.call('ps_capabilities', {})).tools.find((t) => t.name === 'ps_job').enabled, true)
  assert.equal(f.sent(), 1)
})
test('a lost rollback is recoverable, while a preflight rejection stays rejected', async () => {
  for (const rejection of [true, false]) {
    const f = await jobFixture()
    f.reject = rejection
    f.drop = f.rollback = true
    await f.submit()
    await f.restart()
    const r = await f.job('reconcile')
    assert.equal(r.outcome, rejection ? 'rejected' : 'rolledBack')
    assert.equal(r.code, rejection ? 'PROTECTED' : 'CANCELLED')
    assert.equal(r.frozen, false)
    const duplicate = await f.submit()
    assert.equal(duplicate.code, r.code)
    assert.equal(duplicate.status, 'error')
    assert.equal(f.sent(), 1)
  }
})
test('cancel and progress bypass the busy writer, only for the matching job, with either side of the commit race', async () => {
  for (const rollback of [true, false]) {
    const f = await jobFixture()
    const started = Promise.withResolvers(),
      finish = Promise.withResolvers()
    f.rollback = rollback
    f.wait = async (signal) => {
      started.resolve(signal)
      await finish.promise
    }
    const pending = f.submit()
    const signal = await started.promise
    assert.equal((await f.job()).outcome, 'running')
    assert.equal((await f.job('cancel', { requestId: randomUUID() })).code, 'JOB_MISSING')
    assert.ok(!signal.aborted)
    assert.equal((await f.submit()).code, 'BUSY')
    assert.equal((await f.submit({ workKey: randomUUID() })).code, 'REQUEST_CONFLICT')
    assert.equal((await f.job('reconcile')).code, 'BUSY')
    assert.equal((await f.job('cancel')).outcome, 'cancelling')
    assert.ok(signal.aborted)
    finish.resolve()
    const result = await pending
    assert.equal(result.outcome, rollback ? 'rolledBack' : 'committed')
    assert.equal((await f.job()).outcome, result.outcome)
    assert.equal(f.sent(), 1)
  }
})
test('aborted before dispatch never reaches Photoshop or reserves the request ID', async () => {
  const f = await jobFixture()
  assert.equal((await f.submit({}, AbortSignal.abort())).code, 'CANCELLED')
  assert.equal((await f.job()).code, 'JOB_MISSING')
  assert.equal(f.sent(), 0)
  assert.equal((await f.submit()).outcome, 'committed')
})
test('journal signatures bind the pairing, file role and request ID without logging document names', async () => {
  for (const kind of ['job', 'done']) {
    const f = await jobFixture()
    await f.submit()
    const file = join(f.options.dir, kind + '-' + f.requestId + '.json')
    const raw = await readFile(file, 'utf8')
    assert.doesNotMatch(raw, /Private test layer|Sample.psd|atelier-|\.psd|sessionId|layerRef/)
    assert.equal((await workspace({ ...f.options, pair: 'different' })).frozen, true)
    const entry = JSON.parse(raw)
    entry.body.forged = true
    await writeFile(file, JSON.stringify(entry))
    await f.restart()
    assert.equal((await f.job()).code, 'UNKNOWN')
    assert.equal((await f.call('ps_capabilities', {})).writeEnabled, false)
    assert.equal((await f.submit()).code, 'UNKNOWN')
    assert.equal(f.sent(), 1)
  }
})
test('minimized new-document fallback accepts only an independently verified white background and never saves the stale source', async () => {
  for (const mode of ['white', 'dark', 'not-background', 'foreign-result', 'extra-tab']) {
    const f = fixture()
    const add = f.app.documents.add
    f.app.documents.add = async (opts) => {
      const doc = await add(opts)
      doc.layers[0].isBackgroundLayer = mode !== 'not-background'
      f.app.dark = mode === 'dark'
      if (mode === 'extra-tab') f.app.documents.push({ id: 400 })
      return mode === 'foreign-result' ? { id: 999 } : f.source
    }
    await f.list()
    const r = await f.run(newOp)
    if (mode === 'white') {
      assert.equal(r.docs[1].key, 'session:2')
      assert.deepEqual(f.mutations, ['new', 'save'])
    } else {
      assert.equal(r.error, 'UNKNOWN')
      assert.deepEqual(f.mutations, ['new'])
    }
    assert.equal(f.source.path, target)
    assert.equal(f.source.name, 'A0-manual.psd')
  }
})
