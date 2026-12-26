// Local QA only. This builds an independent script for one known, successfully
// checked work document. No undo or diagnostic command is exposed over MCP.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { initializeCanvas, readPsd } from 'ag-psd'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { layout } from '../core/batch.mjs'
import { credentials, pluginData, runtime } from '../adapters/identity.mjs'
import { readSmall } from '../adapters/store.mjs'
const [id, run, documentID, historyID, mode] = process.argv.slice(2)
assert.ok(mode === undefined || mode === '--panel')
assert.match(run, /^codex-[A-Za-z0-9_-]{6}$/)
for (const s of [documentID, historyID]) assert.match(s, /^[1-9][0-9]{0,9}$/)
const { work, store, hostVersion } = await credentials(id, 'none', true, true)
assert.ok(!work.frozen)
const info = JSON.parse(await readSmall(join(runtime, run, 'work.json'), 1024))
const { workKey, action, layerName } = info
assert.equal(await work.verify(workKey), action)
assert.equal(layerName, action === 'new' ? 'T14 · Blank' : 'T14 · Copy')
const checks = JSON.parse(await readSmall(join(runtime, run, 'checks.json'), 65536))
const evidence = checks.results.find((r) => r.action === action && r.originalUnchanged)
assert.ok(evidence && evidence.targetPixels === 6660)
const name = 'atelier-' + workKey + '.psd'
const target = join(await pluginData(hostVersion), name)
initializeCanvas(
  () => {
    throw Error('Unexpected canvas')
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
)
const psd = readPsd(await readSmall(target, 32 * 1024 * 1024), {
  skipLayerImageData: true,
  skipThumbnail: true,
  useImageData: true,
})
const pixels = Buffer.from(psd.imageData.data)
const digest = (algo) => createHash(algo).update(pixels).digest('hex')
assert.equal(digest('sha256'), evidence.initial)
const initial = digest('sha512')
for (const [x1, y1, x2, y2, r, g, b] of [
  [28, 34, 92, 74, 23, 114, 167],
  [104, 34, 168, 74, 227, 98, 88],
  [28, 84, 168, 95, 244, 181, 85],
])
  for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) pixels.set([r, g, b, 255], 4 * (y * 1024 + x))
assert.equal(digest('sha256'), evidence.composite)
const dir = join(runtime, 'paint-check-' + randomUUID())
const normalize = (p) => p.replaceAll('\\', '/')
const spec = {
  panel: mode === '--panel',
  dir: 'file:' + normalize(dir),
  target: normalize(target),
  source: normalize(store.target),
  documentID: Number(documentID),
  historyID: Number(historyID),
  name,
  layerName,
  initial,
  painted: digest('sha512'),
  layers: action === 'new' ? 1 : 18,
}
const src = (p) => readFile(new URL('../' + p, import.meta.url), 'utf8')
const js = [
  'const spec=' + JSON.stringify(spec) + ';',
  'const nacl={}; (function(self,module,require){',
  await src('node_modules/tweetnacl/nacl-fast.js'),
  '})({},{exports:nacl});',
  layout.toString(),
  hostSource,
  'function forHost(require){',
  await src('apps/uxp/photoshop.js'),
  await src('apps/uxp/paint.js'),
  'return {performPaint,preparePlane}}',
  await src('probe/paint-check.js'),
].join('\n')
new Function('return (async()=>{' + js + '})()')
await mkdir(dir)
if (spec.panel) {
  const manifest = {
    manifestVersion: 5,
    id: 'local.psatelier.verify' + randomUUID().slice(0, 8),
    name: 'PS Atelier History QA',
    version: '0.32.0',
    main: 'index.html',
    host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
    entrypoints: [{ type: 'panel', id: 'verify', label: { default: 'Atelier History QA' } }],
  }
  const bootstrap =
    "require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{verify:{show(){},hide(){}}}});"
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' })
  await writeFile(
    join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body>Atelier History QA<script src="main.js"></script></body></html>',
    { flag: 'wx' }
  )
  await writeFile(
    join(dir, 'main.js'),
    bootstrap + '(async()=>{' + js + '})().catch(()=>console.warn("Atelier history check stopped"))',
    { flag: 'wx' }
  )
} else await writeFile(join(dir, 'probe.psjs'), js, { flag: 'wx' })
console.log(dir)
