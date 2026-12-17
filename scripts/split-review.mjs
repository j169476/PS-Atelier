// Local self-contained viewer of the registered flat source and its exclusive mask atlas.
import { readFile, writeFile } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'
import { baseFor, readStep, materialize, asset } from '../adapters/folio-store.mjs'
import { png } from '../adapters/folio-psd.mjs'
import { demand } from '../core/studio.mjs'
import { PNG } from 'pngjs'
const [id, out] = process.argv.slice(2)
const dir = baseFor(id)
const r = await readStep(dir, 0)
const { atlas, width, height, layers } = await materialize(dir, r.doc)
demand(atlas && layers.length === 1 && layers[0].origin === 'source', 'NO_PARTS')
const owners = inflateRawSync(await asset(dir, atlas.key), { maxOutputLength: width * height })
demand(owners.length === width * height, 'MASK_SIZE')
const index = new PNG({ width, height })
const counts = atlas.rows.map(() => 0)
for (let i = 0; i < owners.length; i++) {
  const n = owners[i] - 1
  demand(n >= 0 && n < counts.length, 'MASK_GAP')
  counts[n]++
  index.data[4 * i] = n
  index.data[4 * i + 3] = 255
}
const data = {
  rows: atlas.rows,
  counts,
  source: png(layers[0].image).toString('base64'),
  map: PNG.sync.write(index).toString('base64'),
}
const page = await readFile(new URL('./split-review.html', import.meta.url), 'utf8')
const placeholder = /\/\*ATLAS\*\/\s*null/
demand(placeholder.test(page), 'BROKEN_TEMPLATE')
await writeFile(
  out,
  page.replace(placeholder, () => JSON.stringify(data).replaceAll('<', '\\u003c')),
  { flag: 'wx' }
)
console.log(
  width,
  height,
  counts.length,
  counts.reduce((a, b) => a + b),
  out
)
