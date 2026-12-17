// Reproduce the editable strokes from an audited Live receipt in a new folder.
// This does not load plugin code or touch the PSD, other layers or Photoshop.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { z } from 'zod'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { inkEngine, tiledInk } from '../core/drawing/ink.mjs'
import { compileStudy } from './build-live.mjs'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const archive = z.strictObject({
  version: z.literal(1),
  width: z.int(),
  height: z.int(),
  psd: digest,
  layers: z
    .array(
      z.strictObject({
        layerId: z.int().positive(),
        group: z.string().max(60).nullable(),
        sha256: digest,
        source: z.strictObject({
          name: z.string(),
          part: z.unknown(),
          widths: z.unknown(),
          ink: z.unknown(),
        }),
      })
    )
    .min(1)
    .max(64),
})
export function replayStroke(width, height, source, side = 127) {
  const { study } = compileStudy({ width, height, title: 'Replay', layers: [source] })
  const item = study.layers[0]
  assert.ok(item.ink)
  const line = pathGeometry().flatten([item.part], 1 / 16)[0]
  const engine = inkEngine(line, item.widths, item.ink, item.bounds)
  const data = tiledInk(engine, side)
  assert.equal(hash(data), item.digest)
  return { item, data, samples: engine.samples }
}
export function replayArchive(input, side, visit) {
  const { width, height, layers } = archive.parse(input)
  for (const keys of [
    layers.map((l) => l.layerId),
    layers.map((l) => l.source.ink.id),
    layers.map((l) => l.source.name),
  ])
    assert.equal(new Set(keys).size, layers.length)
  const summary = []
  for (const [index, layer] of layers.entries()) {
    const { item, data, samples } = replayStroke(width, height, layer.source, side)
    assert.equal(item.digest, layer.sha256)
    const entry = {
      index,
      layerId: layer.layerId,
      id: item.ink.id,
      samples,
      bounds: item.bounds,
      sha256: item.digest,
    }
    visit?.(entry, data, item.part)
    summary.push(entry)
  }
  return summary
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [name, side = '127'] = process.argv.slice(2)
  assert.match(name, /^Atelier-[0-9]{13}$/)
  const dir = join(runtime, 'review-' + name)
  await local(dir)
  const source = JSON.parse(await readSmall(join(dir, 'strokes.json'), 1024 * 1024))
  const images = []
  const summary = replayArchive(source, Number(side), ({ bounds: b }, data) => {
    images.push(
      PNG.sync.write({ width: b.right - b.left, height: b.bottom - b.top, data: Buffer.from(data) })
    )
  })
  const out = join(dir, 'replay-' + Number(side))
  await mkdir(out)
  const save = (name, bytes) => writeFile(join(out, name), bytes, { flag: 'wx' })
  for (const [i, bytes] of images.entries()) await save(i + '.png', bytes)
  await save(
    'index.json',
    JSON.stringify({ psd: source.psd, width: source.width, height: source.height, layers: summary }, null, 2)
  )
  console.log(out, summary.length, 'verified')
}
