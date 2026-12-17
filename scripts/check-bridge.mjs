// Exercise two independent stdio processes, then deliberately expire a short test lease.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { credentials, runtime } from '../adapters/identity.mjs'
import { createBridge } from '../adapters/bridge.mjs'
import { createReader } from '../core/reader.mjs'

const id = process.argv[2]
const options = await credentials(id, 'none')
const script = fileURLToPath(new URL('../apps/mcp/main.mjs', import.meta.url))
const report = {}
async function until(probe) {
  const end = Date.now() + 16000
  do {
    if (await probe()) return
    await delay(150)
  } while (Date.now() < end)
  throw Error('Timed out waiting for panel lifecycle event')
}
async function start() {
  const client = new Client({ name: 'atelier-check', version: '0.3.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [script, '--backend', 'panel', '--pair', id],
    stderr: 'pipe',
  })
  await client.connect(transport)
  async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args })
    assert.equal(r.content.length, 1)
    assert.equal(r.content[0].type, 'text')
    return r.structuredContent
  }
  const status = async () => {
    const s = await call('ps_capabilities')
    assert.equal(s.backend, 'panel')
    assert.equal(s.writeEnabled, false)
    assert.equal(s.pixels, 'none')
    return s.transport.state
  }
  return {
    call,
    status,
    async stop() {
      await client.close()
      assert.equal(transport.pid, null)
    },
  }
}
function binding(result) {
  assert.equal(result.status, 'ok')
  assert.equal(result.documents.length, 1)
  const {
    sessionId,
    projectId,
    documents: [{ documentRef, observedRevision }],
  } = result
  return { sessionId, projectId, documentRef, expectedRevision: observedRevision }
}
const a = await start()
let original
try {
  await until(async () => (await a.status()) === 'paired')
  original = binding(await a.call('ps_inspect'))
  const b = await start()
  try {
    assert.equal(await b.status(), 'busy')
    assert.equal((await b.call('ps_inspect')).code, 'BUSY')
    assert.equal((await b.call('ps_apply')).code, 'UNSUPPORTED_TOOL')
    report.secondProcess = 'BUSY'
  } finally {
    await b.stop()
  }
  assert.equal((await a.call('ps_inspect', original)).layerCount, 18)
  report.firstProcess = 'paired'
} finally {
  await a.stop()
}
const host = await createBridge(options, { heartbeat: 300, silence: 2200, lease: 4800 })
try {
  assert.equal(host.port, options.port)
  report.portReleased = true
  const call = createReader({ host, pixels: 'none' })
  await until(() => host.stats.pongs >= 2)
  const next = binding((await call('ps_inspect', {})).data)
  assert.equal((await call('ps_inspect', original)).data.code, 'STALE_BINDING')
  await until(() => host.stats.connections >= 2)
  assert.equal(host.stats.requests, 1)
  assert.equal((await call('ps_inspect', next)).data.code, 'STALE_BINDING')
  assert.equal(host.stats.requests, 1)
  const renewed = binding((await call('ps_inspect', {})).data)
  assert.notEqual(renewed.documentRef, next.documentRef)
  assert.equal((await call('ps_inspect', renewed)).data.layerCount, 18)
  report.leaseExpired = true
  report.replays = 0
  report.previousBinding = 'STALE_BINDING'
  report.stats = host.stats
} finally {
  await host.close()
}
const path = join(runtime, 'bridge-check-' + randomUUID() + '.json')
await writeFile(path, JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(report, path)
