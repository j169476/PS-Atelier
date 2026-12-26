import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { layout } from '../core/batch.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { projectStore } from '../adapters/store.mjs'
import { runtime } from '../adapters/identity.mjs'
import { openCurve, pathCase } from './path-case.mjs'
import { strokeGeometry, widths, validTrial } from '../core/drawing/stroke.mjs'
const brush = process.argv[3] === '--brushes'
const store = await projectStore(process.argv[2])
const id = (brush ? 't19-' : 't18-') + randomUUID()
const folder = join(runtime, id)
const spec = {
  id,
  target: store.target.replaceAll('\\', '/'),
  batches: [true, false].map((keep) => ({ operations: pathCase(keep), requestId: randomUUID() })),
  openCurve,
  ...(brush ? { requests: [randomUUID(), randomUUID()] } : {}),
}
const source = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8')
const manifest = {
  manifestVersion: 5,
  id: 'local.psatelier.qa' + id.slice(4, 12),
  version: '0.32.0',
  name: brush ? 'Atelier brush QA' : 'Atelier path QA',
  main: 'index.html',
  host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
  entrypoints: [{ type: 'panel', id: 'qa', label: { default: 'Atelier path QA' } }],
}
const code = [
  hostSource,
  "require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{qa:{show(){},hide(){}}}});",
  'const spec=' + JSON.stringify(spec) + ';',
  'const geometry=(' + pathGeometry.toString() + ')();',
  layout.toString(),
  ...(brush
    ? [
        'const nacl={};(function(self,module){',
        await source('node_modules/tweetnacl/nacl-fast.js'),
        '})({crypto:crypto},{exports:nacl});',
        "const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');",
        'const compileStroke=(' + strokeGeometry.toString() + ')(geometry);',
        widths.toString(),
        validTrial.toString(),
        await source('apps/uxp/brush.js'),
        'const brushes=brushController();',
      ]
    : []),
  await source('apps/uxp/paths.js'),
  await source('apps/uxp/photoshop.js'),
  await source('apps/uxp/paint.js'),
  ';(async()=>{',
  await source(brush ? 'probe/brush.js' : 'probe/paths.js'),
  '})().catch(e=>console.warn("QA stopped",String(e)))',
].join('\n')
new Function(code)
await mkdir(folder)
const save = (name, body) => writeFile(join(folder, name), body, { flag: 'wx' })
await save('main.js', code)
await save('manifest.json', JSON.stringify(manifest, null, 2))
await save(
  'index.html',
  '<!doctype html><html><head><meta charset="utf-8"></head><body>Atelier QA<script src="main.js"></script></body></html>'
)
console.log(id)
