import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { PNG } from 'pngjs'
import { review } from './report.mjs'
import { bounds, pixelReader, widths, halfSize } from './measure.mjs'

const id = process.argv[2]
if (!/^a0-[a-f0-9-]{36}$/.test(id)) throw Error('Pass the A0 run directory name, without runtime/')
const dir = resolve('runtime', id)
const load = (name) => readFile(resolve(dir, name))
const save = (name, data) => writeFile(resolve(dir, name), data)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const r = JSON.parse(await load('report.json'))
if (r.id !== id || r.status !== 'completed') throw Error('No completed run: ' + r.error)
const checks = {},
  profiles = [],
  pixels = {},
  digests = {},
  nativeThumbnail = {}
for (const [key, meta] of Object.entries(r.reads)) {
  if (!/^[a-z0-9]+$/i.test(key)) throw Error('Invalid read name')
  if (meta.empty || meta.error) continue
  const bytes = await load(key + '.bin')
  digests[key] = hash(bytes)
  pixels[key] = pixelReader(meta, bytes)
  if (['full', 'thumb', 'local', 'localHalf'].includes(key)) {
    await save(key + '.png', PNG.sync.write({ width: meta.width, height: meta.height, data: bytes }))
  }
}
const markers = [
  [16, 16],
  [1008, 16],
  [16, 1008],
  [1008, 1008],
  [512, 512],
]
for (const key of ['full', 'thumb', 'reopened']) {
  checks[key] = markers.every((p) => equal(pixels[key](...p), [20, 132, 156, 255]))
}
for (const key of ['offset', 'crop', 'offsetNearHalf', 'offsetHalf', 'cropHalf', 'againHalf']) {
  const group = key.endsWith('Half') && !key.includes('Near') ? nativeThumbnail : checks
  group[key] =
    equal(bounds(r.reads[key]), { x: 116, y: 420, w: 64, h: 32 }) &&
    equal(pixels[key](140, 430), [224, 84, 48, 128]) &&
    pixels[key](115, 430)[3] === 0
}
checks.clip = digests.offset === digests.crop
for (const key of ['local', 'localNearHalf', 'localHalf', 'againLocal']) {
  const group = ['localHalf', 'againLocal'].includes(key) ? nativeThumbnail : checks
  group[key] =
    equal(bounds(r.reads[key]), { x: 96, y: 400, w: 128, h: 80 }) &&
    equal(pixels[key](141, 431), pixels.full(141, 431))
}
for (const key of ['local', 'offset', 'crop']) {
  const { meta, bytes } = halfSize(r.reads[key], await load(key + '.bin'))
  const reader = pixelReader(meta, bytes)
  checks[key + 'Fallback'] =
    equal(reader(141, 431), pixels[key](141, 431)) && equal(reader(119, 422), pixels[key](119, 422))
  await save(key + '-half.png', PNG.sync.write({ width: meta.width, height: meta.height, data: bytes }))
}
checks.composite =
  equal(pixels.full(141, 431), [239, 169, 151, 255]) &&
  equal(pixels.full(141, 431), pixels.thumb(141, 431)) &&
  equal(pixels.compositeHalf(141, 431), pixels.full(141, 431))
checks.negative =
  !r.edgeError &&
  equal(bounds(r.reads.negative), { x: -16, y: -8, w: 64, h: 32 }) &&
  equal(bounds(r.reads.clipped), { x: 0, y: 0, w: 48, h: 24 }) &&
  equal(pixels.visible(2, 2), [22, 170, 78, 255])
checks.mask =
  equal(r.mask, [0, 255]) &&
  equal(pixels.masked(4, 4), [255, 255, 255, 255]) &&
  equal(pixels.masked(36, 4), [22, 170, 78, 255]) &&
  digests.maskLayer === digests.clipped
checks.effect = equal(pixels.effect(36, 4), [80, 40, 200, 255]) && digests.effectLayer === digests.clipped
checks.empty = ['blank', 'blankHalf'].every(
  (k) => r.reads[k].empty || r.reads[k].error?.includes('invalid empty image region')
)
checks.undo =
  r.history.injected &&
  r.history.cancel.after === 1 &&
  r.history.fault.after === 1 &&
  r.history.commit.after === 2 &&
  r.history.undo === 1
checks.structure = equal(r.saved, r.reopened) && r.saved.paths.length === 4 && r.saved.layers.length === 12
checks.reopenedPixels = digests.full === digests.reopened
checks.restore =
  r.optionsRestored && r.toolBefore === r.toolAfter && r.remaining === 0 && r.rejectedStaleLayer
for (const [i, cell] of r.cells.entries()) {
  const profile = widths(cell.curve, pixels['stroke' + i])
  profiles.push({ preset: cell.preset, pressure: cell.pressure, widths: profile })
  const area = bounds(r.reads['stroke' + i])
  const x = (i % 2) * 512,
    y = Math.floor(i / 2) * 512
  const [a, b, c, d] = cell.curve
  checks['path' + i] =
    equal(cell.points, [
      [a, b, a],
      [d, d, c],
    ]) && equal(cell.points, r.reopened.geometry[r.reopened.paths.indexOf(cell.name)])
  checks['persist' + i] =
    digests['stroke' + i] === digests['reopenedStroke' + i] &&
    equal(r.reads['stroke' + i].sourceBounds, r.reads['reopenedStroke' + i].sourceBounds)
  checks['cell' + i] =
    area.x >= x &&
    area.x + area.w <= x + 512 &&
    area.y >= y &&
    area.y + area.h <= y + 512 &&
    profile.every((w) => w > 0 && w < 40) &&
    cell.settings.brush.hardness._value === 100 &&
    cell.settings.brush.diameter._value === 32 &&
    cell.settings.useTipDynamics === i >= 2 &&
    cell.path === cell.name &&
    r.saved.paths.includes(cell.name) &&
    r.saved.layers.includes(cell.name)
}
checks.four = profiles.length === 4
checks.taper =
  profiles.length === 4 &&
  profiles.slice(0, 3).every((p) => p.widths.every((w) => Math.abs(32 - w) < 1.5)) &&
  profiles[3].widths[0] < 6 &&
  profiles[3].widths[9] > 29 &&
  profiles[3].widths.at(-1) < 6
const result = {
  id,
  checks,
  nativeThumbnail,
  profiles,
  digests,
  psd: hash(await load('A0.psd')),
  script: hash(await load('probe.psjs')),
}
await save('analysis.json', JSON.stringify(result, null, 2))
if (profiles.length === 4)
  await save(
    'review.html',
    review(result, await load('full.png'), await load('localHalf.png'), await load('local-half.png'))
  )
console.log(JSON.stringify({ checks, nativeThumbnail, profiles }))
if (!Object.values(nativeThumbnail).every(Boolean))
  console.warn('UNSUPPORTED: host ROI thumbnails. Use validated 1:1 fallback.')
if (!Object.values(checks).every(Boolean)) process.exitCode = 1
