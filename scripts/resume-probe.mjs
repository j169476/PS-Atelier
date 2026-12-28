import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { softenCommand } from '../core/drawing/soften.mjs'
import { rangeFixtures } from '../core/drawing/range-fixtures.mjs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { runtime } from '../adapters/identity.mjs'
import { bindResume, readResume } from './resume.mjs'

export async function qaBundle(test, spec, files = {}) {
  if (!['resume', 'bench', 'recover', 'soften', 'swatch', 'native', 'desktop'].includes(test))
    throw Error('UNKNOWN_TEST')
  const id = 'lab-' + randomUUID(),
    dir = join(runtime, id)
  const src = async (f) => readFile(new URL('../' + f, import.meta.url), 'utf8')
  const code = [
    hostSource,
    "require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{qa:{show(){},hide(){}}}})",
    ';(async()=>{const spec=' + JSON.stringify(spec),
    ...(test === 'bench' ? ['const fx=(' + rangeFixtures.toString() + ')()'] : []),
    ...(test === 'soften' ? [softenCommand.toString()] : []),
    ...(test === 'swatch' || test === 'native'
      ? [
          'const nacl={}; (function(self,module){',
          await src('node_modules/tweetnacl/nacl-fast.js'),
          '})({crypto:crypto},{exports:nacl});',
          "const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')",
          await src('apps/uxp/brush.js'),
          await src('probe/brush-common.js'),
        ]
      : []),
    await src('apps/uxp/live.js'),
    await src('probe/' + test + '.js'),
    "})().catch(e=>console.warn('Atelier QA',String(e)))",
  ].join('\n')
  new Function(code)
  const manifest = {
    manifestVersion: 5,
    id: 'local.psatelier.q' + id.slice(4, 17).replaceAll('-', ''),
    name: 'PS Atelier ' + test,
    version: '0.33.0',
    main: 'index.html',
    host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
    entrypoints: [{ type: 'panel', id: 'qa', label: { default: 'Atelier QA' } }],
  }
  await mkdir(dir)
  const save = (f, v) => writeFile(join(dir, f), v, { flag: 'wx' })
  for (const [name, bytes] of Object.entries(files)) {
    if (!/^[a-z0-9-]+\.(psd|rgba)$/.test(name)) throw Error('INVALID_FILE')
    await save(name, bytes)
  }
  await save('main.js', code)
  await save(
    'index.html',
    '<!doctype html><meta charset="utf-8"><body>Atelier QA<script src="main.js"></script></body>'
  )
  await save('manifest.json', JSON.stringify(manifest))
  await save('plan.json', JSON.stringify(spec))
  return id
}
export async function resumeProbe(bytes, request) {
  const plan = bindResume(readResume(bytes), request)
  return qaBundle('resume', plan, {
    'source.psd': bytes,
    ...Object.fromEntries(request.patches.map((p, i) => [i + '.rgba', p.data])),
  })
}
