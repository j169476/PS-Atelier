import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { randomUUID } from 'node:crypto'
// For operator tests and replay. A fresh client always fetches a fresh binding.
export async function connectFolio(projectId, { slot, native = false } = {}) {
  const client = new Client({ name: 'atelier-folio-check', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    ...(native && process.env.PS_ATELIER_UXP_CLI
      ? { env: { PS_ATELIER_UXP_CLI: process.env.PS_ATELIER_UXP_CLI } }
      : {}),
    args: [
      'apps/mcp/main.mjs',
      '--backend',
      'atelier',
      '--run',
      projectId,
      '--pixels',
      'region',
      ...(slot ? ['--shelf', slot] : []),
      ...(native ? ['--native'] : []),
    ],
  })
  let binding
  async function call(name, args = {}, expected) {
    const input =
      ['ps_capabilities', 'ps_help', 'ps_job'].includes(name) || name.startsWith('ps_brush_')
        ? args
        : { ...binding, ...args }
    const r = await client.callTool({ name, arguments: input }, undefined, { timeout: 420000 })
    const d = r.structuredContent
    if (expected ? d.code !== expected : d.status !== 'ok')
      throw Error(JSON.stringify([name, d.code, d.cause, d.field, expected]))
    if (name === 'ps_capabilities' || (name === 'ps_apply' && d.outcome === 'committed'))
      binding = { projectId, sessionId: d.sessionId, revision: d.revision }
    const png = r.content.find((c) => c.type === 'image')
    if (png) d.image = Buffer.from(png.data, 'base64')
    return d
  }
  try {
    await client.connect(transport)
    const caps = await call('ps_capabilities')
    return {
      caps,
      call,
      plan: (q) => call('ps_plan', { requestId: randomUUID(), ...q }),
      apply: ({ requestId, planId }) => call('ps_apply', { requestId, planId }),
      close: () => client.close(),
    }
  } catch (e) {
    await client.close()
    throw e
  }
}
