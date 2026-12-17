// Opt-in, local MCP smoke test. No brush paths or catalogue entries in the log.
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { PNG } from 'pngjs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
export async function checkBrushes(slot, native = false, capture = () => {}) {
  const c = new Client({ name: 'atelier-brush-check', version: '1.0.0' })
  const t = new StdioClientTransport({
    command: process.execPath,
    args: [
      'apps/mcp/main.mjs',
      '--backend',
      'brushes',
      '--pixels',
      'region',
      '--shelf',
      slot,
      ...(native ? ['--native'] : []),
    ],
  })
  const query = async (name, args = {}, key) => {
    const r = await c.callTool({ name: 'ps_' + name, arguments: args }, undefined, { timeout: 160000 })
    const d = r.structuredContent
    assert.equal(d.status, 'ok', name + ' ' + (d.code || ''))
    if (key) {
      const b = Buffer.from(r.content.find((x) => x.type === 'image').data, 'base64')
      const png = PNG.sync.read(b)
      assert.equal(png.width, Math.min(d.rows.length, 2) * 300)
      assert.equal(png.height, Math.ceil(d.rows.length / 2) * 104)
      assert.deepEqual(
        d.rows.map((x) => x.index),
        args.indices
      )
      if (args.source === 'photoshop') assert.ok(d.originalsIntact && d.restored)
      await capture(key, d, b)
    }
    return d
  }
  try {
    await c.connect(t)
    const caps = await query('capabilities')
    assert.deepEqual(caps.sources, native ? ['external', 'photoshop'] : ['external'])
    const source = 'external'
    const { rows, assetRevision } = await query('brush_search', { source, limit: 8 })
    assert.ok(rows.length && rows.length <= 8)
    const params = { source, assetRevision, indices: rows.map((x) => x.index) }
    if (rows.every((x) => x.author)) await query('brush_preview', { ...params, author: true }, 'Author')
    const studio = await query('brush_preview', params, 'Studio')
    assert.equal(studio.view, 'studio-approximation')
    await query('brush_preview', { ...params, overrides: { size: 12, flow: 40, angle: -35 } }, 'Fine')
    await query('brush_preview', { ...params, pressure: false, overrides: { size: 36 } }, 'Flat')
    console.log('External shelf verified', rows.length)
    if (!native) return
    const ps = { source: 'photoshop' }
    const groups = await query('brush_groups', ps)
    assert.ok(groups.ready)
    const match = async (keyword, group, limit = 4) =>
      query('brush_search', { ...ps, assetRevision: groups.assetRevision, keyword, group, limit })
    const basics = await match(undefined, '常规画笔')
    assert.ok(basics.rows.length)
    const target = { ...ps, assetRevision: groups.assetRevision, indices: basics.rows.map((r) => r.index) }
    const overrides = { size: 24, opacity: 83, flow: 71, angle: 16, hardness: 62 }
    const normal = await query('brush_preview', target, 'Native')
    const settings = await query('brush_preview', { ...target, overrides }, 'Settings')
    for (const { effective } of settings.rows)
      for (const [k, v] of Object.entries(overrides)) assert.equal(effective[k], v, k)
    const dry = await match('KYLE', '干介质画笔', 1)
    if (dry.rows.length) {
      const pencil = await query(
        'brush_preview',
        { ...target, indices: [dry.rows[0].index], overrides: { size: 28, angle: 74, flow: 38 } },
        'Sampled'
      )
      if (pencil.rows[0].effective.tip === 'sampledBrush') {
        const denied = await c.callTool({
          name: 'ps_brush_preview',
          arguments: { ...target, indices: [dry.rows[0].index], overrides: { hardness: 60 } },
        })
        assert.equal(denied.structuredContent?.code, 'UNSUPPORTED_HARDNESS')
        assert.ok((await query('brush_groups', { ...ps, assetRevision: target.assetRevision })).ready)
      }
    }
    console.log(
      'Native controls, pixels and recovery verified',
      normal.rows.length,
      groups.total,
      dry.rows.length
    )
  } finally {
    await c.close()
  }
}
// Separate opt-in exercise. Experimental tools use their own current options on a two-color layer.
export async function checkBrushTools() {
  const { nativeBatch } = await import('../adapters/native-brushes.mjs')
  const { revision, items, ready } = await nativeBatch()
  assert.ok(ready)
  const index = items.findIndex((i) => i.unique)
  assert.ok(index >= 0)
  for (const experiment of ['pencilTool', 'smudgeTool', 'wetBrushTool']) {
    const r = await nativeBatch({ experiment, revision, indices: [index], over: {}, pressure: true })
    assert.ok(r.restored && r.originalsIntact && r.captures[0].channels > 0)
    console.log(experiment, r.captures[0].channels, 'changed RGB channels')
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--tools') await checkBrushTools()
  else await checkBrushes(process.argv[2], process.argv[3] === '--native')
}
