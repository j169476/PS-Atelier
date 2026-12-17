// Restart the owner and try a competing stdio client. Optional edit test
// expects a separate, authorized edit to the previously verified work PSD.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { credentials, runtime } from '../adapters/identity.mjs'

const [pair, workKey, mode] = process.argv.slice(2)
const edit = mode === '--check-edit'
assert.ok(!mode || edit)
const { work } = await credentials(pair, 'none', true)
assert.equal(work.frozen, false)
assert.equal(await work.verify(workKey), 'copy')
const dir = await mkdtemp(join(runtime, 'session-'))
const report = { pixels: 'none' }
console.log('Evidence', dir)
const script = fileURLToPath(new URL('../apps/mcp/main.mjs', import.meta.url))
async function withClient(run) {
  const client = new Client({ name: 'atelier-document-test', version: '0.4.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [script, '--backend', 'panel', '--pair', pair, '--documents'],
    stderr: 'pipe',
  })
  async function call(name, args = {}, expected) {
    const result = await client.callTool({ name, arguments: args })
    assert.deepEqual(
      result.content.map((c) => c.type),
      ['text']
    )
    const d = result.structuredContent
    if (expected === 'watch' && d.status === 'error') {
      assert.equal(d.code, 'STALE_REVISION')
      return d
    }
    if (expected === 'watch') expected = undefined
    if (expected) {
      assert.equal(d.code, expected)
      assert.deepEqual(d.appliedOps, [])
      return d.code
    }
    assert.equal(d.status, 'ok', d.code)
    return d
  }
  try {
    await client.connect(transport)
    return await run(call)
  } finally {
    await client.close()
  }
}
async function paired(call) {
  for (let i = 0; i < 60; i++) {
    const caps = await call('ps_capabilities')
    assert.equal(caps.pixels, 'none')
    if (caps.transport.state === 'paired') {
      assert.equal(caps.writeEnabled, true)
      return { sessionId: caps.sessionId, projectId: caps.projectId }
    }
    assert.equal(caps.transport.state, 'offline')
    await delay(250)
  }
  throw Error('Panel offline')
}
function closeArgs(base, doc) {
  assert.equal(doc.work.key, workKey)
  assert.equal(doc.work.origin, 'copy')
  return {
    ...base,
    documentRef: doc.documentRef,
    expectedRevision: doc.observedRevision,
    action: 'close',
    workKey,
  }
}
const previous = await withClient(async (call) => {
  const base = await paired(call)
  const start = { ...base, action: 'open', workKey }
  assert.equal((await call('ps_inspect')).documents.length, 1)
  await withClient(async (other) => {
    const caps = await other('ps_capabilities')
    assert.equal(caps.transport.state, 'busy')
    assert.equal(caps.writeEnabled, false)
    report.competitor = await other('ps_document', { ...start, sessionId: caps.sessionId }, 'BUSY')
  })
  const opened = await call('ps_document', start)
  assert.equal(opened.work.paths, 4)
  return closeArgs(base, opened)
})
await withClient(async (call) => {
  const base = await paired(call)
  assert.notEqual(base.sessionId, previous.sessionId)
  report.staleSession = await call('ps_document', previous, 'STALE_BINDING')
  const docs = (await call('ps_inspect')).documents
  assert.equal(docs.length, 2)
  const current = closeArgs(
    base,
    docs.find((d) => d.work?.key === workKey)
  )
  assert.notEqual(current.documentRef, previous.documentRef)
  report.rebound = true
  if (edit) {
    console.log('Waiting up to 120 seconds for an external change on the test copy', workKey)
    await writeFile(join(dir, 'waiting.json'), JSON.stringify({ workKey }), { flag: 'wx' })
    const deadline = Date.now() + 120000
    while (Date.now() < deadline) {
      await delay(750)
      if ((await call('ps_inspect', {}, 'watch')).code === 'STALE_REVISION') {
        report.changed = true
        break
      }
    }
    assert.ok(report.changed, 'No verified edit. Leaving the test copy open.')
    report.closeAfterEdit = await call('ps_document', current, 'STALE_REVISION')
    console.log('Edit protected. Work stays open.')
  } else {
    assert.equal((await call('ps_document', current)).closed, true)
    assert.equal((await call('ps_inspect')).documents.length, 1)
    report.closed = true
  }
})
assert.equal(await work.verify(workKey), 'copy')
await writeFile(join(dir, 'results.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(report)
