// Independent Q04 inspection of a persisted checkpoint. Render diagnostic
// crops from its actual composite, without repainting or resampling a stroke.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { inspectPsd } from '../adapters/checkpoints.mjs'
import { checkPsd } from '../adapters/workspace.mjs'
import { profile, runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { workKey } from '../core/contracts.mjs'
import { compareStroke } from './check-brushes.mjs'

const [pair, run] = process.argv.slice(2)
assert.match(run, /^codex-[a-zA-Z0-9_-]{6}$/)
const { dir, store } = await profile(pair)
const home = join(runtime, run)
await local(home)
const read = async (name) => JSON.parse(await readSmall(join(home, name + '.json'), 65536))
const {
  versions: [v],
} = await read('restore')
const { results } = await read('checks')
assert.equal(v.layers, 5)
assert.equal(v.paths, 4)
const root = join(dir, 'work-' + workKey.parse(v.workKey))
const folder = join(root, 'checkpoint-' + workKey.parse(v.checkpointId))
await local(root)
await local(folder)
const bytes = await readSmall(join(folder, 'image.psd'), 32 * 1024 * 1024)
const proof = inspectPsd(bytes, 'new', 5, checkPsd)
assert.equal(proof.sha256, v.sha256)
assert.equal(proof.composite, v.composite)
const decode = (data) => readPsd(data, { useImageData: true, skipThumbnail: true })
const psd = decode(bytes),
  manual = decode(await store.readBaseline())
const image = Buffer.from(psd.imageData.data)
assert.equal(createHash('sha256').update(image).digest('hex'), results[4].composite)
const layerBytes = (l) => {
  const out = Buffer.alloc(4194304)
  const w = l.right - l.left
  for (let y = l.top; y < l.bottom; y++)
    out.set(l.imageData.data.subarray((y - l.top) * 4 * w, (y - l.top + 1) * 4 * w), 4 * (y * 1024 + l.left))
  return out
}
const preview = new PNG({ width: 960, height: 480 })
const rows = []
for (let i = 0; i < 4; i++) {
  const [name, paths] = proof.savedPaths[i]
  assert.equal(name, 'Atelier ' + (await read('stroke-' + i)).requestId)
  assert.deepEqual(paths, manual.imageResources.savedPaths[i].paths)
  const layer = psd.children[i + 1]
  const reference = manual.children.find((l) => l.name === 'Manual-0' + (i + 1))
  assert.ok(reference && !reference.hidden && !layer.hidden)
  const bounds = (l) => [l.left, l.top, l.right, l.bottom]
  assert.deepEqual(bounds(layer), bounds(reference))
  const result = results[i]
  const diff = compareStroke(result.curve, layerBytes(layer), layerBytes(reference))
  for (const key of Object.keys(diff)) assert.deepEqual(diff[key], result[key])
  rows.push({ preset: result.preset, pressure: result.pressure, ...diff })
  const col = i % 2,
    row = Math.floor(i / 2)
  for (let y = 0; y < 240; y++) {
    const start = 4 * ((144 + row * 512 + y) * 1024 + 16 + col * 512)
    image.copy(preview.data, 4 * ((row * 240 + y) * 960 + col * 480), start, start + 480 * 4)
  }
}
const save = (name, content) => writeFile(join(home, name), content, { flag: 'wx' })
await save('brush-preview.png', PNG.sync.write(preview))
await save('brush-audit.json', JSON.stringify(rows, null, 2))
console.table(
  rows.map(({ preset, pressure, widths, maxWidth, maxAlpha, overlap }) => ({
    preset,
    pressure,
    start: widths[0],
    middle: widths[9],
    end: widths[18],
    maxWidth,
    maxAlpha,
    overlap,
  }))
)
