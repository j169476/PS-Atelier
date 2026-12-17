import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { PNG } from 'pngjs'

async function connect(t, ...args) {
  const client = new Client({ name: 'test', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['apps/mcp/main.mjs', ...args],
    stderr: 'pipe',
  })
  let stderr = ''
  transport.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  t.after(async () => {
    await client.close()
    assert.equal(stderr, '')
    assert.equal(transport.pid, null)
  })
  await client.connect(transport)
  return client
}
async function snapshot(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    ['ps_capabilities', 'ps_inspect', 'ps_preview']
  )
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
  const list = await call('ps_inspect')
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent)
  const { projectId, sessionId, documents } = list.structuredContent
  const { documentRef, observedRevision: expectedRevision } = documents[0]
  const target = { projectId, sessionId, documentRef, expectedRevision }
  const {
    structuredContent: { layers },
  } = await call('ps_inspect', target)
  return {
    call,
    preview: {
      ...target,
      layerRef: layers[0].layerRef,
      bounds: { left: 116, top: 420, right: 120, bottom: 424 },
    },
  }
}
test('stdio defaults to metadata and returns text-only errors, even with hidden fields', async (t) => {
  const { call, preview } = await snapshot(await connect(t))
  assert.equal((await call('ps_capabilities')).structuredContent.pixels, 'none')
  for (const [name, args, code] of [
    ['ps_preview', preview, 'PIXELS_DISABLED'],
    ['ps_preview', { ...preview, pixels: 'full' }, 'INVALID_ARGUMENT'],
    ['ps_inspect', { path: 'C:/private' }, 'INVALID_ARGUMENT'],
    ['ps_apply', {}, 'UNSUPPORTED_TOOL'],
  ]) {
    const result = await call(name, args)
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent.code, code)
    assert.deepEqual(
      result.content.map((c) => c.type),
      ['text']
    )
    assert.ok(!JSON.stringify(result).includes('private'))
  }
})
test('stdio region mode serves a decodable PNG, rejects full-frame and stale session', async (t) => {
  const { call, preview } = await snapshot(await connect(t, '--pixels', 'region'))
  const r = await call('ps_preview', preview)
  assert.equal(r.content[1].mimeType, 'image/png')
  const png = PNG.sync.read(Buffer.from(r.content[1].data, 'base64'))
  assert.equal(png.width, 4)
  assert.equal(png.height, 4)
  assert.deepEqual([...png.data.subarray(0, 4)], [224, 84, 48, 128])
  assert.equal(
    (await call('ps_preview', { ...preview, bounds: undefined })).structuredContent.code,
    'REGION_REQUIRED'
  )
  const second = await snapshot(await connect(t, '--pixels', 'region'))
  assert.equal((await second.call('ps_preview', preview)).structuredContent.code, 'STALE_BINDING')
})
