import { inflateRawSync } from 'node:zlib'
import { z } from 'zod'
import { label, stamp, asset } from './folio-store.mjs'
import { bounds, crop, tight, blank, composite, plane, diff } from './folio-psd.mjs'
import { selectionSchema, warpSchema, repairSchema, select, warp, repair } from '../core/region.mjs'
import { demand, compose, color, guide, stroke } from '../core/studio.mjs'
import { controls, approximate } from './brush-sheet.mjs'
import { loadSet } from './brush-library.mjs'
const id = z.int().min(1).max(40000),
  source = z.union([id, z.literal('composite')])
const decor = {
  name: label,
  group: label.optional(),
  blend: z.enum(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'linear dodge']).optional(),
  opacity: z.int().min(0).max(100).optional(),
  visible: z.boolean().optional(),
  clip: z.boolean().optional(),
}
const shape = (type, fields) => z.strictObject({ type: z.literal(type), ...fields })
export const implementsEdit = {
  partition: shape('partition', {}),
  empty: shape('empty', decor),
  extract: shape('extract', { ...decor, source, selection: selectionSchema }),
  duplicate: shape('duplicate', { ...decor, source }),
  mask: shape('mask', { id, selection: selectionSchema.nullable() }),
  meta: shape('meta', {
    ...Object.fromEntries(Object.entries(decor).map(([k, v]) => [k, v.optional()])),
    group: label.nullable().optional(),
    id,
    above: id.optional(),
  }),
  warp: shape('warp', {
    ids: z.array(id).min(1).max(32),
    warp: warpSchema,
    selection: selectionSchema.optional(),
  }),
  repair: shape('repair', { id, source, repair: repairSchema, selection: selectionSchema }),
  patch: shape('patch', { ...decor, source, repair: repairSchema, selection: selectionSchema }),
  strokes: shape('strokes', { id, steps: z.array(stroke).min(1).max(2048) }),
  shelf: shape('shelf', {
    id,
    index: z.int().min(0).max(2047),
    assetRevision: stamp,
    pressure: z.boolean().default(true),
    overrides: controls.optional(),
    color,
    paths: z.array(guide).min(1).max(2048),
  }),
}
export const editBatch = z
  .array(z.discriminatedUnion('type', Object.values(implementsEdit)))
  .min(1)
  .max(64)
const byId = (d, id) => {
  const l = d.layers.find((l) => l.id === id)
  demand(l, 'MISSING_LAYER')
  return l
}
const writable = (d, id) => {
  const l = byId(d, id)
  demand(!l.locked, 'PROTECTED')
  return l
}
export const target = (d, s) => (s === 'composite' ? composite(d) : plane(d, byId(d, s)))
const flat = (p, data) => ({ width: p.width, height: p.height, data })
function matte(img, m) {
  const cut = tight(flat(img, m), 1)
  demand(cut, 'EMPTY_MASK')
  return cut
}
function trace(doc, labels, rows) {
  const src = doc.layers[0]
  const w = doc.width,
    h = doc.height
  demand(doc.layers.length === 1 && src.origin === 'source' && labels.length === w * h, 'ALREADY_SPLIT')
  const boxes = rows.map(() => ({ left: w, top: h, right: 0, bottom: 0 }))
  for (let y = 0, k = 0; y < h; y++)
    for (let x = 0; x < w; x++, k++) {
      const b = boxes[labels[k] - 1]
      demand(b, 'MASK_GAP')
      b.left = Math.min(x, b.left)
      b.right = Math.max(x + 1, b.right)
      b.top = Math.min(y, b.top)
      b.bottom = y + 1
    }
  const total = boxes.reduce((sum, b) => sum + (b.right - b.left) * (b.bottom - b.top), 0)
  demand(total <= 52 * 1024 ** 2, 'ATLAS_FOOTPRINT')
  src.visible = false
  for (const [i, b] of boxes.entries()) {
    const image = crop(src.image, b),
      mask = { ...image, data: new Uint8ClampedArray(image.width * image.height) }
    for (let y = b.top, k = 0; y < b.bottom; y++)
      for (let x = b.left; x < b.right; x++, k++) {
        if (labels[y * w + x] === i + 1) mask.data[k] = 255
        else image.data.fill(0, 4 * k, 4 * k + 4)
      }
    // One pixel of same-part bleed under the mask prevents exposing unrelated material.
    for (let y = 0, k = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++, k++) {
        if (mask.data[k]) continue
        const a =
          x && mask.data[k - 1]
            ? k - 1
            : x + 1 < image.width && mask.data[k + 1]
              ? k + 1
              : mask.data[k - image.width]
                ? k - image.width
                : mask.data[k + image.width]
                  ? k + image.width
                  : -1
        if (a >= 0) image.data.copyWithin(4 * k, 4 * a, 4 * a + 4)
      }
    doc.layers.push({ id: i + 2, ...rows[i], image, mask, origin: 'traced' })
  }
  demand(!diff(src.image, composite(doc)).count, 'TRACE_MISMATCH')
}
function draw(d, l, steps) {
  demand(new Set(steps.map((s) => s.ink.id)).size === steps.length, 'DUPLICATE_STROKE')
  let base = l.image ? { data: l.image.data, box: bounds(l.image) } : null
  for (let i = 0; i < steps.length; i += 48) {
    try {
      base = compose({ width: d.width, height: d.height }, steps.slice(i, i + 48), base)
    } catch (e) {
      if (e.message !== 'EMPTY_OUTPUT') throw e
      base = null
    }
  }
  if (!base) l.image = null
  else {
    const { left, top, right, bottom } = base.box
    l.image = { left, top, width: right - left, height: bottom - top, data: base.data }
  }
}
function reflect(doc) {
  let base
  let count = 0
  for (const l of doc.layers) {
    if (l.clip) demand(base && base.group === l.group, 'CLIP_GROUP')
    else base = l
    if (l.image) count += l.image.width * l.image.height
    if (l.mask) count += (l.mask.width * l.mask.height) / 4
  }
  demand(doc.layers.length <= 512 && count <= 96 * 1024 ** 2, 'LAYER_BUDGET')
}
export async function editRaster(dir, before, raw, slot) {
  const ops = editBatch.parse(raw)
  const d = { ...before, layers: before.layers.map((l) => ({ ...l })) }
  let next = 1 + Math.max(...d.layers.map((l) => l.id)),
    version,
    strokes = 0
  const changed = new Set()
  for (const op of ops) {
    const { type, id, ...args } = op
    if (type === 'partition') {
      demand(d.atlas, 'NO_PARTS')
      trace(
        d,
        inflateRawSync(await asset(dir, d.atlas.key), { maxOutputLength: d.width * d.height }),
        d.atlas.rows
      )
      for (const l of d.layers) changed.add(l.id)
    } else if (['empty', 'extract', 'duplicate', 'patch'].includes(type)) {
      const { source, selection, repair: method, ...meta } = args
      const l = { id: next++, ...meta, origin: type }
      if (type !== 'empty') {
        const a = target(d, source)
        if (type === 'duplicate') {
          const orig = source === 'composite' ? null : byId(d, source)
          l.image = orig ? orig.image : tight(a)
          if (orig?.mask) l.mask = orig.mask
        } else {
          const m = select(a, selection)
          l.mask = matte(a, m)
          const b = bounds(l.mask)
          if (type === 'extract') l.image = crop(a, b)
          else {
            // Store the correction separately. Feathering belongs to the mask, applied once.
            const hard = m.map((v) => (v ? 255 : 0))
            l.image = crop(repair(a, a, method, hard), b)
          }
        }
      }
      d.layers.push(l)
      changed.add(l.id)
    } else if (type === 'warp') {
      const ids = new Set(op.ids)
      demand(ids.size === op.ids.length, 'DUPLICATE_LAYER')
      const mask = op.selection ? select(composite(d), op.selection) : undefined
      for (const key of ids) {
        const l = writable(d, key),
          img = plane(d, l, false)
        l.image = tight(warp(img, op.warp, mask))
        if (l.mask) {
          const alpha = plane(d, { image: l.mask && { ...l.mask, data: gray(l.mask) }, mask: undefined })
          const moved = warp(alpha, op.warp, mask)
          const m = new Uint8Array(d.width * d.height)
          for (let k = 0; k < m.length; k++) m[k] = moved.data[4 * k + 3]
          l.mask = matte(d, m)
        }
        changed.add(l.id)
      }
    } else {
      const visibilityOnly =
        type === 'meta' && Object.keys(args).length === 1 && typeof args.visible === 'boolean'
      const l = visibilityOnly ? byId(d, id) : writable(d, id)
      changed.add(id)
      if (type === 'meta') {
        const { above, ...other } = args
        if (above) {
          demand(above !== id, 'SAME_LAYER')
          const ref = byId(d, above)
          d.layers.splice(d.layers.indexOf(l), 1)
          d.layers.splice(d.layers.indexOf(ref) + 1, 0, l)
        }
        Object.assign(l, other)
      } else if (type === 'mask') {
        l.mask = op.selection ? matte(d, select(plane(d, l), op.selection)) : null
      } else if (type === 'repair') {
        const a = plane(d, l, false),
          b = target(d, op.source)
        l.image = tight(repair(a, b, op.repair, select(b, op.selection)))
      } else {
        let steps = op.steps
        if (type === 'shelf') {
          demand(slot, 'SOURCE_DISABLED')
          const lib = await loadSet(slot)
          demand(lib.revision === op.assetRevision && (!version || version === lib.revision), 'STALE_ASSET')
          version = lib.revision
          demand(lib.items[op.index], 'INVALID_INDEX')
          const row = (await lib.selected([op.index]))[op.index]
          const { brush } = approximate(row, op.overrides, op.pressure, 'line', op.color)
          steps = op.paths.map((knots, k) => ({
            ...brush,
            ink: { ...brush.ink, id: 'line-' + k },
            type: 'ink',
            knots,
          }))
        }
        strokes += steps.length
        demand(strokes <= 2048, 'STROKE_BUDGET')
        draw(d, l, steps)
      }
    }
    reflect(d)
  }
  return { doc: d, changed: [...changed], strokes, version }
}
function gray(p) {
  const d = new Uint8ClampedArray(p.data.length * 4)
  for (let i = 0; i < p.data.length; i++) d[4 * i + 3] = p.data[i]
  return d
}
