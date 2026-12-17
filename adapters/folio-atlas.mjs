// Local path plan -> disjoint document-sized masks. Topmost selected material owns each sample.
import { readSmall } from './store.mjs'
import { label, hash, pngImage, stamp } from './folio-store.mjs'
import { selectionSchema, select } from '../core/region.mjs'
import { demand } from '../core/studio.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
const row = { name: label, group: label.optional() }
const spec = z.strictObject({
  source: stamp,
  base: z.strictObject(row),
  parts: z
    .array(z.strictObject({ ...row, selection: selectionSchema }))
    .min(1)
    .max(254),
})
export async function buildAtlas(file, plan, destination) {
  const { source, base, parts } = spec.parse(JSON.parse(await readSmall(resolve(plan), 8 * 1024 ** 2)))
  const src = await readSmall(resolve(file), 80 * 1024 ** 2)
  demand(hash(src) === source, 'STALE_SOURCE')
  const img = pngImage(src),
    n = img.width * img.height
  demand((parts.length + 1) * n <= 400 * 1024 ** 2, 'ATLAS_LIMIT')
  const owners = new Uint8Array(n),
    counts = Array(parts.length + 1).fill(0)
  const rows = [base]
  for (const { selection, ...material } of parts) {
    const mask = select(img, selection)
    for (let i = 0; i < n; i++) if (mask[i] >= 128) owners[i] = rows.length
    rows.push(material)
  }
  for (const i of owners) counts[i]++
  demand(counts.every(Boolean), 'MASK_EMPTY')
  const dir = resolve(destination)
  await mkdir(dir)
  const manifest = []
  for (const [i, r] of rows.entries()) {
    const file = 'part-' + i + '.gray'
    await writeFile(
      join(dir, file),
      owners.map((v) => (v === i ? 255 : 0)),
      { flag: 'wx' }
    )
    manifest.push({ ...r, file })
  }
  const atlas = join(dir, 'atlas.json')
  await writeFile(atlas, JSON.stringify(manifest, null, 2), { flag: 'wx' })
  return { source, atlas, counts }
}
