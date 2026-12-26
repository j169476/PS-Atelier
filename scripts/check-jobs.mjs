// Run locally on a disposable calibration copy. The fault is in this process
// only. There is no error injection command on the wire or in the MCP server.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { PNG } from 'pngjs'
import { createReader } from '../core/reader.mjs'
import { encode } from '../apps/mcp/server.mjs'
import { createBridge } from '../adapters/bridge.mjs'
import { credentials, runtime, pluginData, panelPin } from '../adapters/identity.mjs'
import { readSmall } from '../adapters/store.mjs'
import { calibrationBatch } from './check-paint.mjs'

const [pair, mode, run] = process.argv.slice(2)
assert.match(pair, /^bridge-[a-f0-9-]{36}$/)
const layerName = 'T14 · Copy'
const operations = calibrationBatch(layerName)
const save = (home, file, obj) =>
  writeFile(join(home, file + '.json'), JSON.stringify(obj), { flag: 'wx', flush: true })
const binding = (base, d) => ({ ...base, documentRef: d.documentRef, expectedRevision: d.observedRevision })
const sha = (b) => createHash('sha256').update(b).digest('hex')
async function ready(call) {
  for (let i = 0; i < 40; i++) {
    const c = await call('ps_capabilities')
    if (c.available || mode === '--offline') return c
    assert.equal(c.transport.state, 'offline')
    await delay(350)
  }
  throw Error('Panel did not connect')
}

async function prepare(call, home) {
  const { projectId, sessionId, writeEnabled } = await ready(call)
  assert.ok(writeEnabled)
  const base = { projectId, sessionId }
  const { documents } = await call('ps_inspect')
  assert.equal(documents.length, 1)
  assert.equal(documents[0].name, 'A0-manual.psd')
  const source = binding(base, documents[0])
  const pixels = await call('ps_preview', source)
  const workKey = randomUUID(),
    requestId = randomUUID()
  await save(home, 'work', { workKey, action: 'copy', layerName })
  const copy = await call('ps_document', { ...source, workKey, action: 'copy' })
  const target = { ...binding(base, copy), workKey }
  const { planId } = await call('ps_plan', { ...target, operations })
  const apply = { ...target, planId, requestId }
  await save(home, 'apply', apply)
  await save(home, 'experiment', { pair, initial: sha(pixels) })

  return { apply, workKey, requestId, pixels, source, target, base }
}
async function whenStarted(requestId) {
  const file = join(
    await pluginData((await panelPin(join(runtime, pair))).host),
    'receipt-' + pair + '-' + requestId + '.bin'
  )
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    try {
      const entry = await stat(file)
      if (entry.size === 7 && (await readSmall(file, 8192)).toString() === 'started') return true
      if (entry.size > 8) return false
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    await delay(1)
  }

  return false
}
async function interrupt() {
  assert.equal(run, undefined)
  const home = await mkdtemp(join(runtime, 'codex-'))
  const options = await credentials(pair, 'full', true, true)
  const original = options.work.paint
  options.work.paint = (args, invoke, signal, validate) =>
    original(
      args,
      async (msg, session) => {
        const pending = invoke(msg, session)
        if (mode === '--disconnect') {
          if (await Promise.race([whenStarted(msg.requestId), pending.then(() => false)])) process.exit(87)
          throw Error('Missed the in-flight stage')
        }
        const proof = await pending
        assert.equal(proof.outcome, 'committed')
        // Kill this client after the authenticated bridge reply but before
        // validation, durable completion or any result to the caller.
        process.exit(86)
      },
      signal,
      validate
    )
  const host = await createBridge(options)
  try {
    const reader = createReader({ host, encode, pixels: 'full' })
    const call = async (name, args = {}) => {
      const { data, image } = await reader(name, args)
      assert.equal(data.status, 'ok', name + ' ' + (data.code ?? ''))
      return image ? PNG.sync.read(image).data : data
    }
    const { apply, workKey, requestId } = await prepare(call, home)
    console.log('Armed', home, workKey, requestId)
    await call('ps_apply', apply)
    throw Error('Expected process interruption')
  } finally {
    await host.close()
  }
}
async function cancel() {
  assert.equal(run, undefined)
  const home = await mkdtemp(join(runtime, 'codex-'))
  const { client, call } = await connect()
  try {
    const { apply, workKey, requestId, pixels, source, target, base } = await prepare(call, home)
    console.log('Cancel test', home, workKey)
    const { workKey: _, ...binding } = target
    const before = await call('ps_inspect', binding)
    const job = (action) => call('ps_job', { ...base, requestId, action })
    const result = call('ps_apply', apply, 'either')
    await whenStarted(requestId)
    // Native scheduling varies. Only a verified rollback counts as one.

    const progress = await job('status')
    const reply = await job('cancel')
    const final = await result
    const last = await job('status')
    console.log(progress.outcome, reply.outcome, final.outcome, final.code, last.outcome)
    assert.equal(progress.outcome, 'running')
    assert.equal(reply.outcome, 'cancelling')
    assert.equal(last.outcome, 'rolledBack')
    assert.equal(last.code, 'CANCELLED')
    assert.ok(!last.frozen && last.verified)
    assert.ok((await job('reconcile')).liveVerified)
    assert.deepEqual(await call('ps_inspect', binding), before)
    assert.ok((await call('ps_preview', binding)).equals(pixels))
    assert.ok((await call('ps_preview', source)).equals(pixels))
    await call('ps_document', { ...target, action: 'close' })
    console.log('Cancellation verified against history, layers, pixels and source. Closed unchanged work.')
  } finally {
    await client.close()
  }
}
async function connect() {
  const client = new Client({ name: 'job-check', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['apps/mcp/main.mjs', '--backend', 'panel', '--paint', '--pixels', 'full', '--pair', pair],
  })
  await client.connect(transport)
  const call = async (name, args = {}, expected) => {
    const r = await client.callTool({ name, arguments: args })
    const d = r.structuredContent
    if (expected === 'either') return d
    assert.equal(d.status, expected ? 'error' : 'ok', name + ' ' + (d.code ?? ''))
    if (expected) assert.equal(d.code, expected)
    if (name === 'ps_preview') return PNG.sync.read(Buffer.from(r.content[1].data, 'base64')).data
    return d
  }
  return { client, call }
}
async function check() {
  assert.ok(['--blocked', '--offline', '--recover', '--confirm', '--late'].includes(mode))
  assert.match(run, /^codex-[a-zA-Z0-9_-]{6}$/)
  const home = join(runtime, run)
  const load = async (name) => JSON.parse(await readSmall(join(home, name + '.json'), 2048))
  const apply = await load('apply'),
    experiment = await load('experiment')
  assert.equal(experiment.pair, pair)
  const { workKey, requestId } = apply
  const { client, call } = await connect()
  try {
    const caps = await ready(call)
    const { sessionId, projectId } = caps
    assert.notEqual(sessionId, apply.sessionId)
    const base = { projectId, sessionId }
    const job = async (action, expected) => call('ps_job', { ...base, action, requestId }, expected)
    const previous = await job('status')
    const pending = mode !== '--confirm' && mode !== '--late'
    assert.equal(previous.outcome, pending ? 'unknown' : 'committed')
    assert.equal(caps.transport.frozen, pending)
    assert.deepEqual(caps.transport.unresolved, pending ? [requestId] : [])
    await call('ps_apply', { ...apply, planId: randomUUID() }, 'REQUEST_CONFLICT')
    if (pending) {
      assert.equal(previous.appliedOps, null)
      assert.equal(caps.writeEnabled, false)
      await call('ps_apply', apply, 'UNKNOWN')
      await call('ps_document', { ...base, action: 'open', workKey }, 'UNKNOWN')
    }
    if (mode === '--offline' || mode === '--blocked') {
      assert.equal(caps.available, mode !== '--offline')
      await job('reconcile', 'UNKNOWN')
      assert.equal((await job('status')).frozen, true)
      console.log(mode, 'UNKNOWN, frozen, conflict rejected')
      return
    }
    const live = await job('reconcile')
    if (live.outcome === 'rolledBack') {
      assert.ok(pending && live.verified && live.liveVerified && !live.frozen && live.rollback)
      const docs = (await call('ps_inspect')).documents
      const work = docs.find((d) => d.work?.key === workKey)
      assert.ok(work && work.work.active && work.work.batches === 0)
      const current = binding(base, work)
      assert.equal((await call('ps_inspect', current)).layerCount, 18)
      for (const d of docs) assert.equal(sha(await call('ps_preview', binding(base, d))), experiment.initial)
      const replay = await call('ps_apply', apply, live.code)
      assert.ok(replay.historical && replay.replayed)
      assert.equal((await job('status')).outcome, 'rolledBack')
      await call('ps_document', { ...current, workKey, action: 'close' })
      console.log(
        mode,
        'unknown => rolledBack',
        live.code,
        '18 layers, baseline matches, closed unchanged work'
      )
      return
    }
    assert.equal(live.outcome, 'committed')
    assert.ok(live.liveVerified && !live.frozen && live.verified)
    assert.ok((await call('ps_capabilities')).writeEnabled)
    assert.equal((await job('status')).outcome, 'committed')
    const original = (await call('ps_inspect')).documents.find((d) => !d.work)
    const before = await call('ps_preview', binding(base, original))
    assert.equal(sha(before), experiment.initial)
    const current = binding(base, live)
    const after = await call('ps_inspect', current)
    assert.equal(after.layerCount, 19)
    assert.equal(after.work.batches, 1)
    assert.equal(after.layers[0].name, layerName)
    assert.equal(after.layers[0].layerRef, live.changedLayerRefs[0])
    const replay = await call('ps_apply', apply)
    assert.ok(replay.replayed && replay.historical && !replay.documentRef)
    assert.equal(replay.outcome, 'committed')
    assert.deepEqual(await call('ps_inspect', current), after)
    const expected = Buffer.from(before),
      mask = Buffer.alloc(before.length)
    for (const { bounds: b, rgb } of operations.slice(1))
      for (let y = b.top; y < b.bottom; y++)
        for (let x = b.left; x < b.right; x++) {
          const offset = 4 * (y * 1024 + x)
          expected.set([...rgb, 255], offset)
          mask.set([...rgb, 255], offset)
        }
    const composite = await call('ps_preview', current)
    const layer = await call('ps_preview', { ...current, layerRef: after.layers[0].layerRef })
    assert.ok(composite.equals(expected))
    for (let i = 0; i < layer.length; i += 4) {
      assert.equal(layer[i + 3], mask[i + 3])
      if (mask[i + 3]) assert.equal(layer.readUInt32BE(i), mask.readUInt32BE(i))
    }
    const evidence = {
      action: 'copy',
      originalUnchanged: true,
      targetPixels: live.pixels,
      initial: sha(before),
      composite: sha(composite),
      layer: sha(layer),
      layerCount: after.layerCount,
    }
    assert.equal(live.pixels, 6660)
    if (pending || mode === '--late') await save(home, 'checks', { results: [evidence] })
    else assert.deepEqual((await load('checks')).results[0], evidence)
    console.log(mode, previous.outcome, '=>', live.outcome, 'one batch, no replay', evidence)
  } finally {
    await client.close()
  }
}
if (mode === '--interrupt' || mode === '--disconnect') await interrupt()
else if (mode === '--cancel') await cancel()
else await check()
