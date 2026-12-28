import { isAbsolute, dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, writeFile, link, unlink } from 'node:fs/promises'
import { readPsd } from 'ag-psd'
import { z } from 'zod'
import { label, color, demand } from '../core/studio.mjs'
import { qaBundle } from '../scripts/resume-probe.mjs'
import { controls } from './brush-sheet.mjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runNative } from './native-brushes.mjs'
import { runtime } from './identity.mjs'
import { local, readSmall } from './store.mjs'

const coord = z.number().min(0).max(8192)
const points = z
  .array(z.tuple([coord, coord]))
  .min(2)
  .max(128)
const move = z.int().min(-4096).max(4096).default(0)
const tone = z.int().min(0).max(255)
const toneRange = z.tuple([tone, tone]).refine(([lo, hi]) => lo < hi, 'LEVELS_ORDER')
const meta = {
  name: label,
  opacity: z.int().min(1).max(100).optional(),
  blend: z.enum(['normal', 'multiply', 'screen', 'overlay']).optional(),
}
const operation = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('paint'),
      ...meta,
      points: points.optional(),
      size: z.int().min(1).max(48).optional(),
      color: color.optional(),
    })
    .refine((o) => Boolean(o.points) === Boolean(o.size) && Boolean(o.points) === Boolean(o.color)),
  z.strictObject({
    type: z.literal('preset'),
    ...meta,
    points,
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    index: z.int().min(0).max(19999),
    over: controls.default({}),
    pressure: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('duplicate'),
    ...meta,
    source: label,
    dx: move,
    dy: move,
    feather: z.int().min(1).max(64).optional(),
  }),
  z.strictObject({
    type: z.literal('brightness'),
    ...meta,
    brightness: z.int().min(-150).max(150),
    contrast: z.int().min(-50).max(100),
  }),
  z.strictObject({
    type: z.literal('curves'),
    ...meta,
    points: z
      .array(z.tuple([tone, tone]))
      .min(2)
      .max(16)
      .refine((p) => p.every(([x], i) => !i || x > p[i - 1][0]), 'CURVE_ORDER')
      .describe('RGB composite [input, output] pairs in increasing input order, independent of canvas size.'),
  }),
  z.strictObject({
    type: z.literal('levels'),
    ...meta,
    input: toneRange.describe('RGB composite [black, white] input levels in increasing order.'),
    // PSD levl records store midtone gamma in hundredths.
    gamma: z
      .number()
      .min(0.1)
      .max(9.99)
      .multipleOf(0.01)
      .refine((v) => Math.round(v * 100) / 100 === v, 'GAMMA_PRECISION')
      .default(1),
    output: toneRange.default([0, 255]).describe('Increasing [black, white] output levels.'),
  }),
  z.strictObject({
    type: z.literal('smartBlur'),
    ...meta,
    source: label,
    radius: z.number().min(0.5).max(32).multipleOf(0.1),
  }),
  z.strictObject({ type: z.literal('group'), ...meta }),
  z.strictObject({ type: z.literal('smudge'), ...meta, source: label, points }),
])
export const nativeOps = z
  .array(operation)
  .min(1)
  .max(16)
  .refine((ops) => new Set(ops.map((o) => o.name)).size === ops.length, 'NAME_CONFLICT')
  .refine((ops) => ops.every((o, i) => o.type !== 'group' || (i > 0 && i === ops.length - 1)), 'GROUP_ORDER')

const bytesLimit = 768 * 1024 * 1024
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function hashFile(file) {
  const h = createHash('sha256')
  for await (const part of createReadStream(file)) h.update(part)
  return h.digest('hex')
}
function parse(bytes) {
  demand(
    bytes.length >= 26 &&
      bytes.toString('hex', 0, 6) === '384250530001' &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3,
    'UNSUPPORTED_PSD'
  )
  const w = bytes.readUInt32BE(18),
    h = bytes.readUInt32BE(14)
  demand(w >= 1 && h >= 1 && w <= 8192 && h <= 8192 && w * h <= 25000000, 'CANVAS_BUDGET')
  const doc = readPsd(bytes, { skipThumbnail: true, skipCompositeImageData: true, skipLayerImageData: true })
  demand(!doc.artboards && !doc.linkedFiles?.some((l) => l.linkedFile || !l.data), 'EXTERNAL_ASSET')
  return doc
}
function inventory(ls, path = [], rows = []) {
  demand(path.length <= 32, 'LAYER_BUDGET')
  for (const l of ls) {
    demand(rows.length < 2048, 'LAYER_BUDGET')
    rows.push({
      name: l.name,
      path,
      group: !!l.children,
      clip: !!l.clipping,
      hidden: !!l.hidden,
      opacity: l.opacity,
      blend: l.blendMode,
      mask: !!l.mask,
      smart: !!l.placedLayer,
      toneSha: ['curves', 'levels'].includes(l.adjustment?.type)
        ? sha(JSON.stringify([l.adjustment.type, l.adjustment.channels, l.adjustment.values]))
        : undefined,
    })
    if (l.children) inventory(l.children, [...path, l.name], rows)
  }
  return rows
}
function bounds(op, width, height) {
  const p = op.points
  demand(
    p.every(([x, y]) => x < width && y < height),
    'OUTSIDE_CANVAS'
  )
  const length = p.slice(1).reduce((v, [x, y], i) => v + Math.hypot(x - p[i][0], y - p[i][1]), 0)
  demand(length > 0 && length <= 8192, 'STROKE_BUDGET')
  const r = op.type === 'paint' ? Math.ceil(op.size / 2) + 1 : 64
  const xs = p.map((k) => k[0]),
    ys = p.map((k) => k[1])
  const left = Math.max(0, Math.floor(Math.min(...xs)) - r),
    right = Math.min(width, Math.ceil(Math.max(...xs)) + r)
  const top = Math.max(0, Math.floor(Math.min(...ys)) - r),
    bottom = Math.min(height, Math.ceil(Math.max(...ys)) + r)
  demand((right - left) * (bottom - top) <= 1048576, 'STROKE_BUDGET')
  return { left, right, top, bottom }
}
export function planNative(bytes, request) {
  const ops = nativeOps.parse(request)
  const { width, height, children } = parse(bytes)
  const rows = inventory(children || [])
  demand(rows.length > 0 && rows.length + ops.length <= 2048, 'LAYER_BUDGET')
  const available = rows.map((l) => l.name)
  const masked = new Set(rows.filter((l) => l.mask).map((l) => l.name))
  for (const o of ops) {
    demand(!available.includes(o.name), 'NAME_CONFLICT')
    if (o.source) demand(available.filter((n) => n === o.source).length === 1, 'AMBIGUOUS_LAYER')
    if ((o.type === 'duplicate' || o.type === 'smudge') && (masked.has(o.source) || o.feather)) {
      if (o.feather && masked.has(o.source)) o.reuseMask = true
      masked.add(o.name)
    }
    if (o.points && o.type !== 'curves') o.box = bounds(o, width, height)
    available.push(o.name)
  }
  return { rows, spec: { width, height, ops }, sourceSha: sha(bytes) }
}
function verifyLayer(o, l) {
  demand(
    l &&
      !l.hidden &&
      l.name === o.name &&
      (!o.blend || l.blendMode === o.blend) &&
      (!o.opacity || Math.abs(l.opacity * 100 - o.opacity) < 0.5),
    'LAYER_DRIFT'
  )
  if (o.type === 'smartBlur') {
    const filters = l.placedLayer?.filter?.list
    demand(
      filters?.length === 1 &&
        filters[0].enabled &&
        filters[0].type === 'gaussian blur' &&
        filters[0].filter.radius.units === 'Pixels' &&
        Math.abs(filters[0].filter.radius.value - o.radius) < 0.001,
      'FILTER_DRIFT'
    )
    return { radius: o.radius }
  }
  if (o.type === 'brightness') {
    const a = l.adjustment
    demand(
      a?.type === 'brightness/contrast' && a.brightness === o.brightness && a.contrast === o.contrast,
      'ADJUSTMENT_DRIFT'
    )
    return { brightness: a.brightness, contrast: a.contrast }
  }
  if (o.type === 'curves' || o.type === 'levels') {
    const a = l.adjustment
    demand(!l.clipping && a?.type === o.type && Array.isArray(a.channels), 'ADJUSTMENT_DRIFT')
    if (o.type === 'curves') {
      const [composite, ...others] = a.channels
      demand(
        composite?.length === o.points.length &&
          composite.every(({ input, output }, i) => input === o.points[i][0] && output === o.points[i][1]) &&
          others.every(
            (c) =>
              !c.length || (c.length === 2 && c.every((p, i) => p.input === i * 255 && p.output === p.input))
          ),
        'ADJUSTMENT_DRIFT'
      )
      return { points: composite.map(({ input, output }) => [input, output]) }
    }
    // ag-psd removes trailing identity levels records, including the composite for a neutral layer.
    demand(a.channels.length <= 1, 'ADJUSTMENT_DRIFT')
    const c = a.channels[0]
    const input = c ? [c.shadowInput, c.highlightInput] : [0, 255]
    const output = c ? [c.shadowOutput, c.highlightOutput] : [0, 255]
    const gamma = c ? c.midtoneInput : 1
    demand(
      gamma === o.gamma &&
        input.every((v, i) => v === o.input[i]) &&
        output.every((v, i) => v === o.output[i]),
      'ADJUSTMENT_DRIFT'
    )
    return { input, gamma, output }
  }
  if (o.feather) {
    demand(l.mask && !l.mask.disabled && l.mask.userMaskFeather === o.feather, 'MASK_DRIFT')
    return { feather: o.feather }
  }
  return {}
}
export function verifyNative(plan, bytes, log) {
  const {
    rows,
    spec: { width, height, ops },
    sourceSha,
  } = plan
  demand(
    photoshopVersions.includes(log.host) &&
      log.originalsIntact &&
      log.reopened &&
      log.undo &&
      log.redo &&
      log.restored &&
      log.results?.length === ops.length,
    'HOST_UNVERIFIED'
  )
  const doc = parse(bytes)
  demand(doc.width === width && doc.height === height, 'FORMAT_DRIFT')
  const group = ops.at(-1).type === 'group' ? doc.children.at(-1) : null
  if (group) demand(group.children?.length === ops.length - 1, 'GROUP_DRIFT')
  const retained = inventory(doc.children.slice(0, group ? -1 : -ops.length))
  demand(JSON.stringify(rows) === JSON.stringify(retained), 'STACK_DRIFT')
  const additions = group ? [...group.children, group] : doc.children.slice(-ops.length)
  const results = ops.map((o, i) => {
    const l = additions[i],
      item = log.results[i]
    demand(
      l?.id === item.id && item.type === o.type && item.name === o.name && (!o.box || item.pixels > 0),
      'REOPEN_DRIFT'
    )
    if (o.type === 'smudge') demand(item.beforeDigest && item.beforeDigest !== item.digest, 'NO_MARK')
    return { ...item, ...verifyLayer(o, l) }
  })
  return {
    host: log.host,
    originalsIntact: true,
    restored: true,
    reopened: true,
    undo: true,
    redo: true,
    width,
    height,
    before: rows.length,
    after: rows.length + ops.length,
    results,
    sourceSha,
    outputSha: sha(bytes),
  }
}

// Paths come only from a trusted local caller. No pathname crosses the plugin boundary.
export async function nativeEdit(inputFile, outputFile, ops, beforeHost = () => {}) {
  demand(
    [inputFile, outputFile].every((f) => isAbsolute(f) && /\.psd$/i.test(f)),
    'INVALID_FILE'
  )
  await local(dirname(outputFile))
  const existing = await lstat(outputFile).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  demand(!existing, 'OUTPUT_EXISTS')
  let raw = await readSmall(inputFile, bytesLimit)
  const plan = planNative(raw, ops)
  const id = await qaBundle('native', plan.spec, { 'source.psd': raw })
  raw = null
  const staged = join(runtime, id, 'source.psd')
  demand((await hashFile(staged)) === plan.sourceSha, 'STALE_REVISION')
  const { log, file } = await runNative(id, plan.spec, 1200, beforeHost)
  const result = await readSmall(file, bytesLimit)
  const proof = verifyNative(plan, result, log)
  demand((await hashFile(inputFile)) === plan.sourceSha, 'STALE_REVISION')
  // Only publish a complete file. A concurrent writer can never be overwritten.
  const tmp = join(dirname(outputFile), randomUUID() + '.tmp')
  await writeFile(tmp, result, { flag: 'wx', flush: true, mode: 0o600 })
  try {
    await link(tmp, outputFile)
  } finally {
    await unlink(tmp)
  }
  // These two disposable copies were generated solely for this successful invocation.
  await Promise.allSettled([unlink(staged), unlink(file)])
  return proof
}
