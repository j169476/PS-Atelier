import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { inkEngine } from '../core/drawing/ink.mjs'
import { replayArchive } from './replay-ink.mjs'

export async function labHTML(archive) {
  const layers = []
  replayArchive(archive, 127, ({ index, bounds, samples }, bytes, part) => {
    const source = archive.layers[index].source
    const line = pathGeometry().flatten([part], 1 / 16)[0]
    layers.push({ source, line, bounds, samples })
  })
  const template = await readFile(new URL('ink-lab.html', import.meta.url), 'utf8')
  const data = { layers, width: archive.width, height: archive.height }
  return template
    .replace('/*engine*/', () => inkEngine.toString())
    .replace(/\/\*study\*\/\s*null/, () => JSON.stringify(data).replaceAll('<', '\\u003c'))
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const name = process.argv[2]
  assert.match(name, /^Atelier-[0-9]{13}$/)
  const dir = join(runtime, 'review-' + name)
  await local(dir)
  const data = JSON.parse(await readSmall(join(dir, 'strokes.json'), 1024 * 1024))
  const out = join(dir, 'ink.html')
  await writeFile(out, await labHTML(data), { flag: 'wx' })
  console.log(out)
}
