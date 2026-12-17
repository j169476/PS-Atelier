import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { PNG } from 'pngjs'
import { toolsFor } from '../../core/contracts.mjs'
import { createReader } from '../../core/reader.mjs'

export function encode(bytes, width, height) {
  return PNG.sync.write({ data: Buffer.from(bytes), width, height })
}
export async function serve(host, pixels, protocol) {
  const call = protocol?.call ?? createReader({ host, pixels, encode })
  const server = new Server({ name: 'ps-atelier', version: '0.31.1' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: protocol?.tools ?? toolsFor(host) }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const { data, image } = await call(params.name, params.arguments ?? {}, extra.signal)
    const content = [{ type: 'text', text: JSON.stringify(data) }]
    if (image) content.push({ type: 'image', mimeType: 'image/png', data: image.toString('base64') })
    return { content, structuredContent: data, isError: data.status === 'error' }
  })
  if (host.close) {
    const dispose = () => {
      void host.close()
    }
    process.stdin.once('end', dispose)
    server.onclose = dispose
    for (const event of ['SIGINT', 'SIGTERM'])
      process.once(event, async () => {
        await host.close()
        await server.close()
        process.stdin.pause()
      })
  }
  await server.connect(new StdioServerTransport())
}
