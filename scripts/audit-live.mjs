// Offline QA for trusted, locally generated Live studies. Reads only the
// named bundle and its host receipt. This is not an MCP checkpoint.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { initializeCanvas, readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { canvasFits, stagePlan } from '../core/drawing/canvas.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { replayStroke } from './replay-ink.mjs'
import { lightViews } from '../core/drawing/light.mjs'
import { checkScene, verifyScene } from '../core/drawing/scene-check.mjs'
import { verifyLightViews, verifyComposites } from '../core/drawing/light-check.mjs'
import { variantViews, checkRig, checkExpressionScope } from '../core/drawing/variants.mjs'
import { verifyMaterialCrop } from '../core/drawing/material-check.mjs'

const hash = (data) => createHash('sha256').update(data).digest('hex')
const json = (data) => JSON.parse(data.toString('utf8'))
const limit = 128 * 1024 * 1024
const liveNib = new Function(
  (await readFile(new URL('../apps/uxp/live.js', import.meta.url), 'utf8')) + ';return liveNib'
)()
function inkDigest(layer, expected, b) {
  const l = layer,
    im = l.imageData,
    stride = b.right - b.left
  assert.ok(im && im.width === l.right - l.left && im.height === l.bottom - l.top)
  assert.ok(l.left >= b.left && l.right <= b.right && l.top >= b.top && l.bottom <= b.bottom)
  const pixels = Buffer.alloc(expected.length)
  for (let y = l.top; y < l.bottom; y++)
    for (let x = l.left; x < l.right; x++) {
      const offset = ((y - l.top) * im.width + x - l.left) * 4
      if (im.data[offset + 3])
        pixels.set(im.data.subarray(offset, offset + 4), 4 * ((y - b.top) * stride + x - b.left))
    }
  for (let i = 0; i < expected.length; i += 4) if (!expected[i + 3]) expected.fill(0, i, i + 3)
  const digest = hash(pixels)
  assert.equal(digest, hash(expected), layer.name)
  return digest
}
function comparePath(path, item) {
  assert.ok(path && path.name === item.name && path.paths.length === 1 && path.paths[0].open)
  const { knots } = path.paths[0]
  assert.equal(knots.length, item.part.points.length)
  let peak = 0
  for (const [i, q] of item.part.points.entries()) {
    const expected = [...q.incoming, ...q.anchor, ...q.outgoing]
    for (const [k, x] of expected.entries()) peak = Math.max(peak, Math.abs(knots[i].points[k] - x))
  }
  assert.ok(peak <= 1 / 8192)
  return peak
}
export async function auditLive(
  label,
  id,
  { includeSource = false, forExport = false, includeLayers = false } = {}
) {
  assert.match(label, /^[a-z0-9-]{1,48}$/)
  assert.match(id, /^Atelier-[0-9]{13}$/)
  const bundle = join(runtime, 'live-' + label)
  const folder = join(
    process.env.APPDATA,
    'Adobe',
    'UXP',
    'PluginsStorage',
    'PHSP',
    '25',
    'Developer',
    'local.psatelier.live',
    'PluginData'
  )
  await local(bundle)
  await local(folder)
  const read = (suffix, max) => readSmall(join(folder, id + suffix), max)
  const log = json(await read('.json', 65536))
  assert.ok(log.name === id && log.status === 'saved')
  const first = (await readSmall(join(bundle, 'main.js'), 1024 * 1024))
    .toString('utf8')
    .split('\n', 1)[0]
    .trim()
  assert.ok(first.startsWith('const study=') && first.endsWith(';'))
  const { width, height, title, layers, groups, lighting, variants, scene, stages } = JSON.parse(
    first.slice(12, -1)
  )
  assert.ok([lighting, variants, scene].filter(Boolean).length <= 1)
  const scenes = scene && checkScene({ width, height, groups, layers, scene })
  if (variants) {
    assert.ok(!lighting)
    checkRig({ width, height, groups, layers, variants })
  }
  assert.ok(canvasFits(width, height))
  if (width > 2048 || height > 2048) assert.ok(variants && !layers.some((l) => l.ink))
  if (stages) assert.ok(variants && stagePlan(stages, layers.length))
  assert.deepEqual(log.stages, stages)
  assert.ok(layers.length > 0 && layers.length <= 64 && layers.length === log.history.length)
  const flat = groups === undefined
  if (flat) assert.ok(forExport && layers.length <= 40 && log.groups === undefined)
  else assert.ok(groups.length > 0 && groups.length <= 16 && groups.length === log.groups.length)
  const checks = (groups ?? []).filter((g) => g.compare)
  // Older or deliberately unrecorded runs have no comparison files.
  // If any were recorded, require the whole set even for an export.
  const poses = variants && variantViews(variants, groups)
  const views = scenes
    ? scenes.slice(1)
    : variants
      ? poses.slice(1)
      : lighting
        ? lightViews(lighting, groups)
        : []
  const capture =
    Boolean(variants || scene) ||
    (lighting && (!forExport || log.views !== undefined || log.comparisons !== undefined))
  if (capture) assert.ok(log.views?.length === views.length && log.comparisons?.length === 0)
  if (!views.length) assert.equal(log.views, undefined)
  const compare = !views.length && (!forExport || (log.comparisons?.length ?? 0) > 0)
  if (compare) assert.ok(checks.length > 0 && checks.length <= 8 && log.comparisons?.length === checks.length)
  const bytes = await read('.psd', limit)
  assert.ok(
    bytes.toString('ascii', 0, 4) === '8BPS' &&
      bytes.readUInt16BE(4) === 1 &&
      bytes.readUInt32BE(14) === height &&
      bytes.readUInt32BE(18) === width &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3
  )
  initializeCanvas(
    () => {
      throw Error('Unexpected canvas')
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  )
  const doc = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  assert.equal(doc.children.length, (flat ? layers.length : groups.length) + 1)
  const background = doc.children[0]
  const checkLayer = (layer, mode) => {
    assert.equal(layer.blendMode, mode)
    assert.equal(layer.opacity, 1)
    assert.ok(!layer.clipping && !layer.mask && !layer.vectorMask && !layer.effects && !layer.adjustment)
  }
  checkLayer(background, 'normal')
  assert.ok(!background.hidden && !background.children && background.left === 0 && background.top === 0)
  assert.ok(background.right === width && background.bottom === height)
  assert.ok(
    background.imageData.data.length === width * height * 4 &&
      background.imageData.data.every((v) => v === 255)
  )
  const paths = doc.imageResources?.savedPaths ?? []
  const audit = {
    width,
    height,
    frames: log.frames,
    psd: hash(bytes),
    composite: hash(doc.imageData.data),
    paths: paths.length,
    maxPathError: 0,
    layers: [],
    groups: [],
    comparisons: [],
  }
  const images = []
  const strokes = { version: 1, width, height, psd: audit.psd, layers: [] }
  const ids = new Set()
  let index = 0,
    knot = 0,
    comp = 0
  for (const [i, plan] of (groups ?? [{}]).entries()) {
    const g = flat ? { children: doc.children.slice(1) } : doc.children[i + 1]
    if (!flat) {
      const recorded = log.groups[i]
      checkLayer(g, 'pass through')
      assert.equal(g.name, plan.name)
      assert.equal(g.name, recorded.name)
      assert.equal(g.id, recorded.id)
      assert.equal(!!g.hidden, !!plan.hidden)
      // Early group receipts predate hidden sketches. All their groups were visible.
      assert.equal(recorded.hidden === undefined ? false : recorded.hidden, !!plan.hidden)
      assert.equal(g.children.length, plan.count)
      assert.deepEqual(g.children.map((l) => l.id).reverse(), recorded.children)
      audit.groups.push({ name: g.name, id: g.id, count: g.children.length, hidden: !!g.hidden })
    }
    for (const l of g.children) {
      const m = layers[index],
        b = m.bounds
      assert.equal(l.id, log.history[index].layer)
      checkLayer(l, 'normal')
      assert.ok(!l.hidden && !l.children && l.name === m.name)
      assert.ok(
        [b.left, b.right, b.top, b.bottom].every(Number.isInteger) &&
          b.left >= 0 &&
          b.right <= width &&
          b.top >= 0 &&
          b.bottom <= height &&
          b.left < b.right &&
          b.top < b.bottom
      )
      let pixels
      if (m.part) {
        audit.maxPathError = Math.max(audit.maxPathError, comparePath(paths[knot++], m))
        if (m.ink) {
          const event = log.history[index]
          assert.equal(event.stroke, m.ink.id)
          assert.equal(event.renderer, m.ink.renderer)
          assert.ok([8, 24].includes(event.frames) && !ids.has(event.stroke))
          ids.add(event.stroke)
          const source = { name: m.name, part: m.input, widths: m.widths, ink: m.ink }
          const { item, data, samples } = replayStroke(width, height, source)
          assert.deepEqual(m, item)
          pixels = data
          strokes.layers.push({ layerId: l.id, group: g.name ?? null, sha256: item.digest, source })
          audit.ink ??= []
          audit.ink.push({
            layerId: l.id,
            id: event.stroke,
            renderer: event.renderer,
            frames: event.frames,
            samples,
          })
        } else {
          assert.equal(log.history[index].stroke, undefined)
          pixels = liveNib(pathGeometry().flatten([m.part], 1 / 16)[0], m.widths, m.rgb, b).advance(1)
        }
      } else pixels = await readSmall(join(bundle, index + '.rgba'), width * height * 4)
      assert.equal(pixels.length, 4 * (b.right - b.left) * (b.bottom - b.top))
      audit.layers.push({ id: l.id, name: l.name, bounds: b, sha256: inkDigest(l, pixels, b) })
      index++
    }
    if (!compare || !plan.compare) continue
    const p = log.comparisons[comp]
    assert.equal(p.name, g.name)
    assert.ok(p.changed > 0, 'No visible material change for ' + g.name)
    assert.equal(p.file, id + '-off-' + comp + '.rgb')
    const crop = await read('-off-' + comp + '.rgb', width * height * 3)
    const result = verifyMaterialCrop(doc.imageData, g.children, p, crop)
    const b = result.bounds
    audit.comparisons.push({ name: g.name, ...result, sha256: hash(crop) })
    images.push(
      PNG.sync.write(
        { width: b.right - b.left, height: b.bottom - b.top, data: crop },
        { inputColorType: 2, colorType: 2, inputHasAlpha: false }
      )
    )
    comp++
  }
  assert.equal(index, layers.length)
  assert.equal(knot, paths.length)
  if (stages) {
    audit.stages = []
    const flatLayers = doc.children.slice(1).flatMap((g) => g.children)
    for (const end of stages) {
      const buf = await read('-stage-' + end + '.psd', limit)
      assert.ok(buf.readUInt32BE(14) === height && buf.readUInt32BE(18) === width)
      const st = readPsd(buf, { useImageData: true, skipThumbnail: true })
      assert.equal(st.children.length, end + 1)
      assert.deepEqual(st.imageResources.iccProfile, doc.imageResources.iccProfile)
      const frozen = st.children.slice(1)
      let count = 0,
        offset = 0
      const visible = []
      for (const g of groups) {
        for (let k = 0; k < g.count && offset + k < end; k++) {
          const i = offset + k,
            actual = frozen[i],
            expected = flatLayers[i]
          checkLayer(actual, 'normal')
          assert.equal(actual.name, expected.name)
          assert.equal(actual.id, expected.id)
          assert.equal(!!actual.hidden, g.hidden && end > offset + g.count)
          for (const key of ['left', 'top', 'right', 'bottom']) assert.equal(actual[key], expected[key])
          assert.ok(
            Buffer.from(
              actual.imageData.data.buffer,
              actual.imageData.data.byteOffset,
              actual.imageData.data.byteLength
            ).equals(Buffer.from(expected.imageData.data))
          )
          if (!actual.hidden) visible.push(actual)
          if (layers[i].part) count++
        }
        offset += g.count
      }
      assert.ok(!st.children[0].hidden && st.children[0].imageData.data.every((v) => v === 255))
      assert.deepEqual(st.imageResources.savedPaths ?? [], paths.slice(0, count))
      const rgb = Buffer.alloc(width * height * 3)
      for (let j = 0, k = 0; j < rgb.length; j += 3, k += 4) {
        rgb[j] = st.imageData.data[k]
        rgb[j + 1] = st.imageData.data[k + 1]
        rgb[j + 2] = st.imageData.data[k + 2]
        assert.equal(st.imageData.data[k + 3], 255)
      }
      verifyComposites({
        width,
        height,
        frames: [rgb],
        groups: [{ name: 'Stage', hidden: false, children: visible }],
        views: [{ name: 'Stage', show: [], hide: [] }],
      })
      audit.stages.push({ end, paths: count, psd: hash(buf), composite: hash(rgb) })
    }
  }
  const captures = []
  if (capture) {
    const baseline = Buffer.alloc(width * height * 3)
    const data = doc.imageData.data
    for (let i = 0, j = 0; i < data.length; i += 4) {
      assert.equal(data[i + 3], 255)
      baseline[j++] = data[i]
      baseline[j++] = data[i + 1]
      baseline[j++] = data[i + 2]
    }
    captures.push(baseline)
    for (const [i, v] of views.entries()) {
      const suffix = '-view-' + i + '.rgb'
      assert.deepEqual(log.views[i], { name: v.name, file: id + suffix })
      captures.push(await read(suffix, baseline.length))
    }
    const evidence = {
      width,
      height,
      groups: doc.children.slice(1).map((g) => ({ ...g, hidden: !!g.hidden })),
      frames: captures,
    }
    if (variants) {
      audit.variants = variants
      audit.pairs = checkExpressionScope({ ...evidence, variants })
    }
    const review = scene && verifyScene({ ...evidence, scene })
    if (review) {
      audit.scene = scene
      audit.pairs = review.pairs
    }
    const checked = review
      ? review.stats
      : variants
        ? verifyComposites({ ...evidence, views: poses })
        : verifyLightViews({ ...evidence, lighting })
    audit.views = checked.map((v, i) => ({ ...v, sha256: hash(captures[i]) }))
  }
  const preview = PNG.sync.write({ width, height, data: Buffer.from(doc.imageData.data) })
  return {
    title,
    audit,
    images,
    preview,
    ...(capture ? { captures } : {}),
    ...(strokes.layers.length ? { strokes } : {}),
    ...(includeSource ? { bytes } : {}),
    ...(includeLayers ? { document: doc, recipe: layers } : {}),
  }
}
export async function reviewHTML({ title, audit, preview, images, sequence = false }) {
  const template = await readFile(new URL('live-review.html', import.meta.url), 'utf8')
  const groups = audit.comparisons.map(({ name, changed, bounds, peak }, i) => ({
    name,
    changed,
    bounds,
    peak,
    image: images[i].toString('base64'),
  }))
  const data = {
    title,
    sequence,
    width: audit.width,
    height: audit.height,
    count: audit.groups.length,
    paths: audit.paths,
    preview: preview.toString('base64'),
    groups,
  }
  return template.replace('__REPORT__', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
}
export async function lightingHTML({ title, audit, captures }) {
  assert.equal(captures?.length, 4)
  const template = await readFile(new URL('light-review.html', import.meta.url), 'utf8')
  const { width, height } = audit
  const frames = captures.map((data) =>
    PNG.sync
      .write({ width, height, data }, { inputColorType: 2, colorType: 2, inputHasAlpha: false })
      .toString('base64')
  )
  const names = audit.views.map((v) => v.name)
  return template.replace('__STUDY__', () =>
    JSON.stringify({ title, width, height, names, frames }).replaceAll('<', '\\u003c')
  )
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [label, id, mode, ...extra] = process.argv.slice(2)
  assert.ok(!extra.length && (mode === undefined || mode === '--ink'))
  const study = await auditLive(label, id, { forExport: mode === '--ink', includeLayers: true })
  if (mode === '--ink') assert.ok(study.strokes, 'No ink-v1 strokes recorded')
  const { audit, preview, images } = study
  const dir = join(runtime, 'review-' + id)
  await mkdir(dir)
  const save = (file, data) => writeFile(join(dir, file), data, { flag: 'wx' })
  await save('preview.png', preview)
  if (study.captures) {
    if (audit.variants || audit.scene) {
      const { variantHTML, variantFiles } = await import('./variant-review.mjs')
      const files = variantFiles(study)
      for (const f of files) await save(f.file, f.bytes)
      audit.files = files.map(({ name, file, sha256 }) => ({ name, file, sha256 }))
      const html = audit.scene ? (await import('./scene-review.mjs')).sceneHTML : variantHTML
      await save('review.html', await html(study, files))
    } else await save('review.html', await lightingHTML(study))
    console.table(
      audit.views.map(({ name, peakError, changed }) => ({ name, peakError, changed: changed[0] ?? 0 }))
    )
  }
  for (const [i, bytes] of images.entries()) await save('off-' + i + '.png', bytes)
  await save('audit.json', JSON.stringify(audit, null, 2))
  if (study.strokes) await save('strokes.json', JSON.stringify(study.strokes))
  if (images.length) await save('review.html', await reviewHTML(study))
  if (audit.comparisons.length)
    console.table(audit.comparisons.map(({ name, changed, peak }) => ({ name, changed, peak })))
  if (audit.ink) console.log(audit.ink.length, 'ink strokes verified')
  console.log(dir, audit.layers.length, audit.paths, audit.maxPathError)
}
