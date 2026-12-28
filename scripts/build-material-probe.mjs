// A one-shot, local test on a newly created document. Only the two fixed
// fixtures are accepted. Raw layers never travel through an MCP call.
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { projectStore, readSmall, local } from '../adapters/store.mjs'
import { materialCase } from './material-case.mjs'
import assert from 'node:assert/strict'

const [run, flag] = process.argv.slice(2)
assert.ok(
  process.argv.length === 3 || (process.argv.length === 4 && ['--study', '--mask-test'].includes(flag))
)
const store = await projectStore(run)
const study = !!flag
const id = 't21-' + randomUUID(),
  dir = join(runtime, id)
const plugin = 'local.psatelier.t' + id.slice(4, 16).replaceAll('-', '')
const input = join(runtime, 'local-study', 'planes')
async function artwork() {
  await local(join(runtime, 'local-study'))
  await local(input)
  const { width, height, layers } = JSON.parse(await readSmall(join(input, 'layers.json'), 8192))
  assert.ok(width === 1536 && height === 1536 && layers.length >= 3 && layers.length <= 20)
  const data = async (n, bytes) => {
    const a = await readSmall(join(input, n), bytes)
    assert.equal(a.length, bytes)
    return a
  }
  return {
    width,
    height,
    layers: await Promise.all(
      layers.map(async ({ name, mask, clip }, i) => ({
        name,
        rgba: await data(i + '.rgba', width * height * 4),
        clip: clip === true,
        ...(mask ? { mask: await data(i + '.gray', width * height) } : {}),
      }))
    ),
  }
}
const { width, height, layers, selection } = study ? await artwork() : materialCase()
// A second independent rendering of the local study. Only attenuate a
// small disk on its single gray mask. Keep every original plane intact.
if (flag === '--mask-test') {
  const masked = layers.filter((l) => l.mask)
  assert.equal(masked.length, 1)
  const { mask } = masked[0]
  for (let y = 192; y <= 320; y++)
    for (let x = 896; x <= 1024; x++) {
      const r = Math.hypot(x - 960, y - 256)
      if (r <= 64) {
        const i = y * width + x
        mask[i] = Math.max(0, mask[i] - Math.max(1, Math.round(200 * (1 - (r / 64) ** 2))))
      }
    }
}
await mkdir(dir)
const save = (file, bytes) => writeFile(join(dir, file), bytes, { flag: 'wx' })
const spec = { id, plugin, study, width, height, target: store.target.replaceAll('\\', '/'), layers: [] }
const names = new Set()
for (const [i, l] of layers.entries()) {
  assert.ok(/^[a-zA-Z0-9 -]{1,50}$/.test(l.name) && !names.has(l.name))
  names.add(l.name)
  assert.ok(!l.clip || (i > 0 && !layers[i - 1].clip))
  assert.ok(l.rgba.length === width * height * 4 && (!l.mask || l.mask.length === width * height))
  await save(i + '.rgba', l.rgba)
  if (l.mask) await save(i + '.gray', l.mask)
  spec.layers.push({
    name: l.name,
    mask: !!l.mask,
    clip: !!l.clip,
    ...(l.mask ? { maskSha256: createHash('sha256').update(l.mask).digest('hex') } : {}),
    sha256: createHash('sha256').update(l.rgba).digest('hex'),
  })
}
if (selection) await save('selection.gray', selection)
const source = await readFile(new URL('../probe/materials.js', import.meta.url), 'utf8')
const js = `require('uxp').entrypoints.setup({plugin:{create(){},destroy(){}},panels:{qa:{show(){},hide(){}}}})
${hostSource}
;(async()=>{const spec=${JSON.stringify(spec)}
${source}
})().catch(e=>console.warn('Material QA',String(e)))`
new Function(js)
await save('spec.json', JSON.stringify(spec, null, 2))
await save(
  'manifest.json',
  JSON.stringify(
    {
      manifestVersion: 5,
      id: plugin,
      name: 'PS Atelier · Material QA',
      version: '0.33.0',
      main: 'index.html',
      host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
      entrypoints: [{ type: 'panel', id: 'qa', label: { default: 'Material QA' } }],
    },
    null,
    2
  )
)
await save(
  'index.html',
  '<!doctype html><html><head><meta charset="utf-8"></head><body>Atelier QA<script src="main.js"></script></body></html>'
)
await save('main.js', js)
console.log(id)
