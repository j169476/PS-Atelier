// One-shot, fixed synthetic inputs. No command channel or filesystem grants.
import { boardCrop } from '../core/drawing/range.mjs'
import { readSmall } from '../adapters/store.mjs'
import { auditRange } from './audit-range.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { rangeFixtures } from '../core/drawing/range-fixtures.mjs'
const modes = ['depth', 'wide', 'mixed', 'boards', 'large', 'perf1', 'perf2', 'perf4']
const [mode, replay] = process.argv.slice(2)
assert.ok((process.argv.length === 3 || (process.argv.length === 4 && !!replay)) && modes.includes(mode))
const filename = mode === 'large' ? 'sample.psb' : 'sample.psd'
let bytes
if (replay) {
  assert.ok(!mode.startsWith('perf'))
  const previous = await auditRange(replay, false)
  assert.equal(previous.mode, mode)
  bytes = await readSmall(join(runtime, replay, filename), 32 * 1024 * 1024)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), previous.sha256)
}
const id = 't31-' + randomUUID(),
  plugin = 'local.psatelier.q' + id.slice(4, 17).replaceAll('-', '')
const dir = join(runtime, id)
const source = await readFile(new URL('../probe/range.js', import.meta.url), 'utf8')
const spec = { id, plugin, mode, replay }
const code = `require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{qa:{show(){},hide(){}}}})
${hostSource}
;(async()=>{const spec=${JSON.stringify(spec)}
${rangeFixtures.toString()}
${boardCrop.toString()}
${source}
})().catch(e=>console.warn('Range QA',String(e)))`
new Function(code)
const manifest = {
  manifestVersion: 5,
  id: plugin,
  name: 'PS Atelier · Range QA',
  version: '0.32.0',
  main: 'index.html',
  host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
  entrypoints: [{ type: 'panel', id: 'qa', label: { default: 'Range QA' } }],
}
await mkdir(dir)
const save = (k, v) => writeFile(join(dir, k), v, { flag: 'wx' })
if (replay) await save(filename, bytes)
await save('manifest.json', JSON.stringify(manifest, null, 2))
await save('spec.json', JSON.stringify(spec))
await save(
  'index.html',
  '<!doctype html><meta charset="utf-8"><body>Atelier QA<script src="main.js"></script></body>'
)
await save('main.js', code)
console.log(id)
