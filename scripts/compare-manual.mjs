import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readPsd, initializeCanvas } from 'ag-psd'
import { widths, pixelReader } from './measure.mjs'

initializeCanvas(
  () => {
    throw Error('Canvas not needed for raw layer comparison')
  },
  (width, height) => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  })
)
const id = process.argv[2]
if (!/^a0-[a-f0-9-]{36}$/.test(id)) throw Error('Expected the original A0 run id')
const dir = resolve('runtime', id)
const load = (name) => readFile(resolve(dir, name))
const sha = (data) => createHash('sha256').update(data).digest('hex')
const report = JSON.parse(await load('report.json'))
const evidence = JSON.parse(await load('analysis.json'))
const original = await load('A0.psd')
const manual = await load('A0-manual.psd')
if (report.id !== id || report.status !== 'completed' || evidence.id !== id || sha(original) !== evidence.psd)
  throw Error('Baseline mismatch')
function parse(data) {
  const doc = readPsd(data, { useImageData: true, skipThumbnail: true })
  if (doc.width !== 1024 || doc.height !== 1024 || doc.bitsPerChannel !== 8 || doc.colorMode !== 3)
    throw Error('Unexpected PSD format')
  return doc
}
function layer(doc, name) {
  const matches = doc.children.filter((l) => l.name === name)
  if (matches.length !== 1 || !matches[0].imageData) throw Error('Missing or ambiguous layer ' + name)
  return matches[0]
}
function meta(l) {
  const {
    left,
    top,
    right,
    bottom,
    imageData: { width, height },
  } = l
  if (width !== right - left || height !== bottom - top) throw Error('Invalid bounds')
  return { sourceBounds: { left, top, right, bottom }, width, height, level: 0, components: 4 }
}
function compare(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) throw Error('Mismatched pixel arrays')
  let changed = 0,
    alphaChanged = 0,
    maxAlpha = 0,
    maxRGB = 0,
    total = 0,
    union = 0,
    intersection = 0
  for (let i = 0; i < a.length; i += 4) {
    const da = Math.abs(a[i + 3] - b[i + 3])
    const rgb = Math.max(...[0, 1, 2].map((k) => Math.abs(a[i + k] - b[i + k])))
    if (da || rgb) changed++
    if (da) alphaChanged++
    maxAlpha = Math.max(maxAlpha, da)
    total += da
    if (a[i + 3] && b[i + 3]) maxRGB = Math.max(maxRGB, rgb)
    intersection += Math.min(a[i + 3], b[i + 3])
    union += Math.max(a[i + 3], b[i + 3])
  }
  return {
    changed,
    alphaChanged,
    maxAlpha,
    maxRGB,
    alphaAbsSum: total,
    weightedOverlap: union ? intersection / union : null,
  }
}
const base = parse(original),
  ui = parse(manual)
if (report.cells.length !== 4) throw Error('Expected four A0 strokes')
const pairs = report.cells.map(({ name, curve, preset, pressure }, i) => {
  const source = layer(base, name),
    ref = layer(ui, name),
    target = layer(ui, 'Manual-0' + (i + 1))
  if (!ref.hidden || target.hidden) throw Error('Hide original and show manual layer ' + (i + 1))
  if (!isDeepStrictEqual(meta(ref), meta(source)) || !isDeepStrictEqual(meta(target), meta(source)))
    throw Error('Stroke bounds differ for ' + name)
  if (sha(source.imageData.data) !== sha(ref.imageData.data)) throw Error('Original layer changed: ' + name)
  const measure = (l) => widths(curve, pixelReader(meta(l), l.imageData.data))
  const scripted = measure(source),
    interactive = measure(target)
  const maxWidthDelta = +Math.max(...scripted.map((v, j) => Math.abs(v - interactive[j]))).toFixed(2)
  return {
    name,
    target: target.name,
    preset,
    pressure,
    sourceBounds: meta(source).sourceBounds,
    ...compare(source.imageData.data, target.imageData.data),
    scripted,
    interactive,
    maxWidthDelta,
  }
})
const summary = {
  baselineSHA256: sha(original),
  manualSHA256: sha(manual),
  layers: ui.children.length,
  composite: compare(base.imageData.data, ui.imageData.data),
  pairs,
}
await writeFile(resolve(dir, 'comparison.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
