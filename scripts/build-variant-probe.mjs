// Local-only QA builder. Pin all input pixels before creating a fresh bundle.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { checkHand } from './audit-variant-edit.mjs'
import { initializeCanvas, readPsd } from 'ag-psd'
export async function buildVariantProbe({ master, hand, audit, replacement }) {
  const { width, height } = audit
  const { target, mark, paths } = checkHand({ master, hand, audit })
  initializeCanvas(
    () => {
      throw Error('canvas')
    },
    (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
  )
  const doc = readPsd(hand, { skipThumbnail: true, useImageData: true })
  const previous = doc.children.flatMap((g) => g.children ?? []).find((l) => l.id === target.id)
    .imageData.data
  assert.equal(replacement.length, previous.length)
  for (let i = 3; i < previous.length; i += 4) assert.equal(replacement[i], previous[i])
  const id = 't32-' + randomUUID()
  const dir = join(runtime, id)
  const src = async (name) => readFile(new URL('../' + name, import.meta.url), 'utf8')
  const spec = { target, mark, paths, width, height }
  const code = [
    hostSource,
    "require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{qa:{show(){},hide(){}}}})",
    ';(async()=>{const spec=' + JSON.stringify(spec),
    await src('apps/uxp/live.js'),
    await src('probe/variant.js'),
    "})().catch(e=>console.warn('Variant QA',String(e)))",
  ].join('\n')
  new Function(code)
  const manifest = {
    manifestVersion: 5,
    id: 'local.psatelier.q' + id.slice(4, 17).replaceAll('-', ''),
    name: 'PS Atelier · Variant QA',
    version: '0.32.0',
    main: 'index.html',
    host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
    entrypoints: [{ type: 'panel', id: 'qa', label: { default: 'Variant QA' } }],
  }
  await mkdir(dir)
  const save = (f, v) => writeFile(join(dir, f), v, { flag: 'wx' })
  await save('hand.psd', hand)
  await save('patch.rgba', replacement)
  await save('main.js', code)
  await save(
    'index.html',
    '<!doctype html><meta charset="utf-8"><body>Variant QA<script src="main.js"></script></body>'
  )
  await save('manifest.json', JSON.stringify(manifest))
  return id
}
