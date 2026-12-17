import { z } from 'zod'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { maxBytes, sha } from './edition.mjs'
import { readSmall } from './store.mjs'
import { imageBook, planeHash } from './project-book.mjs'
import {
  demand,
  compose,
  selection,
  mask,
  recipe,
  guide,
  label,
  pathPart,
  uid,
  pen,
  boxOK,
  union,
  trim,
  offset,
} from '../core/studio.mjs'
import { area, width, height } from '../core/pixels.mjs'
import { workKey, rect } from '../core/contracts.mjs'

const layer = z.int().positive()
const safety = { undo: z.boolean().default(false) }
const add = z.strictObject({
  name: label,
  steps: recipe,
  mask: mask.optional(),
  clip: z.boolean().default(false),
})
export const edit = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('paint'),
    layers: z.array(add).min(1).max(12),
    group: label.optional(),
    ...safety,
  }),
  z.strictObject({ kind: z.literal('edit'), id: layer, steps: recipe, ...safety }),
  z.strictObject({ kind: z.literal('mask'), id: layer, mask, ...safety }),
  z.strictObject({
    kind: z.literal('meta'),
    id: layer,
    rename: label.optional(),
    duplicate: label.optional(),
    visible: z.boolean().optional(),
    opacity: z.number().min(1).max(100).optional(),
    above: layer.optional(),
  }),
  z.strictObject({
    kind: z.literal('transform'),
    id: layer,
    dx: z.int().min(-4096).max(4096),
    dy: z.int().min(-4096).max(4096),
    scale: z.number().min(0.1).max(4),
    degrees: z.number().min(-360).max(360),
    ...safety,
  }),
  z.strictObject({
    kind: z.literal('attach'),
    id: layer,
    shadow: layer,
    name: uid,
    knots: guide,
    brush: pen,
    origin: z.enum(['source', 'manual']),
    ...safety,
  }),
  z.strictObject({ kind: z.literal('brush'), stroke: uid, brush: pen, ...safety }),
  z.strictObject({ kind: z.literal('sync'), ticket: workKey, name: uid, ...safety }),
  z.strictObject({
    kind: z.literal('native'),
    effect: z.enum(['gradient', 'shape', 'smart', 'blur']),
    id: layer.optional(),
    name: label.optional(),
    radius: z.number().min(0.5).max(6).optional(),
    colors: z
      .array(z.array(z.int().min(0).max(255)).length(3))
      .min(1)
      .max(2)
      .optional(),
    box: rect.optional(),
    angle: z.int().min(-179).max(180).optional(),
  }),
  z.strictObject({ kind: z.literal('checkpoint') }),
])
function move(src, size, e) {
  const c = Math.cos((e.degrees * Math.PI) / 180),
    s = Math.sin((e.degrees * Math.PI) / 180)
  const b = src.box,
    w = width(b),
    h = height(b),
    x0 = b.left + w / 2,
    y0 = b.top + h / 2
  const rx = ((Math.abs(w * c) + Math.abs(h * s)) * e.scale) / 2,
    ry = ((Math.abs(h * c) + Math.abs(w * s)) * e.scale) / 2
  const box = {
    left: Math.floor(x0 + e.dx - rx + 1e-8),
    right: Math.ceil(x0 + e.dx + rx - 1e-8),
    top: Math.floor(y0 + e.dy - ry + 1e-8),
    bottom: Math.ceil(y0 + e.dy + ry - 1e-8),
  }
  demand(boxOK(box, size), 'OUTSIDE_CANVAS')
  const data = Buffer.alloc(area(box) * 4)
  for (let y = box.top; y < box.bottom; y++)
    for (let x = box.left; x < box.right; x++) {
      const u = (x + 0.5 - x0 - e.dx) / e.scale,
        v = (y + 0.5 - y0 - e.dy) / e.scale
      const X = Math.floor(u * c + v * s + x0),
        Y = Math.floor(v * c - u * s + y0)
      if (X >= b.left && X < b.right && Y >= b.top && Y < b.bottom) {
        const i = offset(b, X, Y)
        data.set(src.data.subarray(i, i + 4), offset(box, x, y))
      }
    }
  return trim({ data, box })
}
export function pathKnots(p) {
  demand(p?.paths?.length === 1 && p.paths[0].open, 'INVALID_GUIDE')
  return p.paths[0].knots.map((k) => [k.points.slice(0, 2), k.points.slice(2, 4), k.points.slice(4, 6)])
}
const closeKnots = (a, b) =>
  a.length === b.length && a.flat(2).every((n, i) => Math.abs(n - b.flat(2)[i]) < 0.002)
export function replaceStroke(bindings, e) {
  const matches = bindings.flatMap((b) => b.steps.filter((s) => s.ink?.id === e.stroke).map((s) => [b, s]))
  demand(matches.length === 1 && e.brush.ink.id === e.stroke, 'INVALID_STROKE')
  const [b, s] = matches[0]
  delete s.tip
  Object.assign(s, e.brush)
  return b
}
export async function prepareEdit(book, head, input) {
  const e = edit.parse(input),
    size = book.meta,
    bindings = structuredClone(head.bindings),
    writable = head.writable.slice()
  let source = await book.bytesAt(head.n),
    before = source ? imageBook(source) : null
  const ops = []
  // Do not allocate all requested layers before enforcing the spool budget.
  let bytes = 0
  const row = (id) => before?.planes.get(id)
  function target(id) {
    const l = row(id)
    demand(writable.includes(id) && l && !l.row.protected, 'PROTECTED')
    return l
  }
  function pixel(id, empty = false) {
    const l = target(id)
    demand(l.row.kind === 'pixel' && !l.row.hidden && (l.data ? boxOK(l.box, size) : empty), 'INVALID_LAYER')
    return l
  }
  const isolated = (id) => {
    const l = target(id).row
    const peers = before.layers.filter((r) => r.parent === l.parent)
    demand(!l.clip && !peers[peers.findIndex((a) => a.id === id) + 1]?.clip, 'CLIP_DEPENDENCY')
  }
  const taken = (id) => bindings.some((b) => [b.id, b.shadow].includes(id))
  const update = (id, p) => {
    pixel(id, true)
    ops.push({ kind: 'patch', id, box: p.box, rgba: p.data })
  }
  const publicName = (name) =>
    demand(
      !before?.layers.some((l) => l.name === name) && !ops.some((op) => op.name === name),
      'NAME_CONFLICT'
    )
  const remember = (id, name, steps, base) => bindings.push({ id, name, base, steps })
  const regenerate = async (binding) => {
    const orig = binding.base === null ? null : imageBook(await book.bytesAt(binding.base))
    let base = orig?.planes.get(binding.id)
    if (binding.shadow) {
      const { warp } = await import('../core/warp.mjs')
      const { initial, knots, shadow } = binding
      const changed = !closeKnots(initial, knots)
      if (changed) base = warp(base, initial, knots, size, 1)
      const shadowPlane = orig.planes.get(shadow)
      update(shadow, changed ? warp(shadowPlane, initial, knots, size, 0.74) : shadowPlane)
      binding.steps[0].knots = knots
    }
    update(binding.id, compose(size, binding.steps, base))
  }
  if (e.kind === 'paint') {
    for (const item of e.layers) {
      publicName(item.name)
      demand(!item.clip || ops.length > 0, 'INVALID_CLIP')
      const p = compose(size, item.steps)
      bytes += p.data.length + (item.mask ? size.width * size.height : 0)
      demand(bytes <= 96 * 1024 * 1024, 'PAINT_BUDGET')
      ops.push({
        kind: 'new',
        name: item.name,
        box: p.box,
        rgba: p.data,
        clip: item.clip,
        ...(item.mask ? { gray: selection(item.mask, size) } : {}),
      })
      remember(null, item.name, item.steps, null)
    }
    if (e.group) {
      publicName(e.group)
      ops.push({ kind: 'group', name: e.group })
    }
  } else if (e.kind === 'edit') {
    const l = pixel(e.id, true)
    demand(!taken(e.id), 'BOUND_LAYER')
    update(e.id, compose(size, e.steps, l.data ? l : null))
    remember(e.id, l.row.name, e.steps, l.data ? head.n : null)
  } else if (e.kind === 'mask') {
    const m = pixel(e.id).layer.mask
    demand(
      !m ||
        (!m.fromVectorData &&
          !m.disabled &&
          !m.positionRelativeToLayer &&
          !m.userMaskFeather &&
          [undefined, 255].includes(m.userMaskDensity)),
      'COMPLEX_MASK'
    )
    ops.push({ kind: 'mask', id: e.id, create: !m, gray: selection(e.mask, size) })
  } else if (e.kind === 'transform') {
    demand(!taken(e.id), 'BOUND_LAYER')
    update(e.id, move(pixel(e.id), size, e))
  } else if (e.kind === 'meta') {
    const l = target(e.id)
    demand(Object.keys(e).length === 3, 'ONE_META_CHANGE')
    if (e.duplicate) {
      isolated(e.id)
      publicName(e.duplicate)
    }
    if (e.above) {
      isolated(e.id)
      isolated(e.above)
    }
    if (e.rename) publicName(e.rename)
    if (e.above) demand(target(e.above).row.parent === l.row.parent && e.id !== e.above)
    demand(l.row.kind !== 'group' || e.visible !== undefined || e.rename, 'PROTECTED')
    ops.push(e)
  } else if (e.kind === 'attach') {
    const { name, id, knots, shadow, origin } = e
    demand(
      id !== shadow && !taken(id) && !taken(shadow) && !before?.paths.some((p) => p.name === name),
      'BOUND_LAYER'
    )
    pixel(id)
    pixel(shadow)
    const part = pathPart(knots, size)
    demand(
      closeKnots(
        knots,
        part.points.map((p) => [p.incoming, p.anchor, p.outgoing])
      ),
      'GUIDE_PRECISION'
    )
    const binding = {
      name,
      id,
      shadow,
      initial: knots,
      knots,
      base: head.n,
      origin,
      steps: [{ type: 'ink', knots, ...e.brush }],
    }
    bindings.push(binding)
    ops.push({ kind: 'path', name, part })
    await regenerate(binding)
  } else if (e.kind === 'brush') {
    await regenerate(replaceStroke(bindings, e))
  } else if (e.kind === 'sync') {
    const b = bindings.find((b) => b.name === e.name && b.shadow)
    demand(b, 'INVALID_GUIDE')
    const dir = join(book.base, 'input-' + e.ticket)
    const note = await book.load(dir, 'input')
    demand(note.ticket === e.ticket && note.parent === head.revision, 'STALE_REVISION')
    const candidate = await readSmall(join(dir, 'saved.psd'), maxBytes)
    demand(sha(candidate) === note.pin, 'BAD_RECORD')
    const doc = imageBook(candidate)
    const rest = (p) => p.paths.filter((t) => t.name !== b.name)
    demand(
      same(before.layers, doc.layers) &&
        same(rest(before), rest(doc)) &&
        same(before.size, doc.size) &&
        before.dpi === doc.dpi &&
        sha(before.imageData.data) === sha(doc.imageData.data),
      'MANUAL_CONFLICT'
    )
    const path = doc.paths.find((p) => p.name === b.name)
    const knots = pathKnots(path)
    pathPart(knots, size)
    demand(!closeKnots(knots, b.knots) && knots.length === b.initial.length, 'UNCHANGED_GUIDE')
    b.knots = knots
    source = candidate
    before = doc
    await regenerate(b)
  } else if (e.kind === 'native') {
    if (e.effect !== 'shape') demand(!e.box)
    if (e.effect !== 'gradient') demand(e.angle === undefined)
    if (e.effect !== 'blur') demand(e.radius === undefined)
    if (e.effect === 'shape' && e.box) demand(boxOK(e.box, size), 'OUTSIDE_CANVAS')
    if (e.effect === 'gradient') demand(e.colors?.length === 2)
    if (['smart', 'blur'].includes(e.effect)) {
      demand(!e.name && !e.colors)
      const l = target(e.id)
      demand(!taken(e.id), 'BOUND_LAYER')
      demand(!l.row.hidden && l.row.kind === (e.effect === 'blur' ? 'smart' : 'pixel'), 'INVALID_LAYER')
    } else {
      demand(!e.id && e.name && e.colors)
      publicName(e.name)
    }
    if (e.effect === 'smart') isolated(e.id)
    if (e.effect === 'blur')
      demand(e.radius && Math.abs(e.radius * 10 - Math.round(e.radius * 10)) < 1e-6, 'INVALID_RADIUS')
    ops.push(e)
  } else {
    demand(!head.n && !source, 'INVALID_RECIPE')
    // Photoshop omits the layer table for a lone white background.
    ops.push({ kind: 'new', name: 'Studio canvas', clip: false })
  }
  demand(Buffer.byteLength(JSON.stringify({ bindings, e })) < 3500000, 'RECIPE_BUDGET')
  const ids = bindings.flatMap((b) => b.steps.filter((s) => s.ink).map((s) => s.ink.id))
  demand(ids.length === new Set(ids).size, 'DUPLICATE_STROKE')
  const total = ops.reduce((n, p) => n + (p.rgba?.length ?? 0) + (p.gray?.length ?? 0), 0)
  demand(total <= 96 * 1024 * 1024, 'PAINT_BUDGET')
  const regions = ops
    .filter((p) => p.rgba || p.gray)
    .map((p) =>
      p.gray
        ? { left: 0, top: 0, right: size.width, bottom: size.height }
        : union(row(p.id)?.data ? row(p.id).box : null, p.box)
    )
  return { ops, bindings, writable, before, source, e, regions }
}
function verifyMask(layer, gray, { width, height }) {
  const m = layer.mask
  demand(m && !m.disabled && !m.invert, 'MASK_DRIFT')
  const w = m.right - m.left
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v =
        x < m.left || x >= m.right || y < m.top || y >= m.bottom
          ? m.defaultColor
          : m.imageData?.data[4 * ((y - m.top) * w + x - m.left)]
      demand(v === gray[y * width + x], 'MASK_DRIFT')
    }
}
function verifyNative(op, n, after, before) {
  const layer = after.planes.get(n.id).layer
  const rgb = (c) => [c.r, c.g, c.b].map(Math.round)
  const fill = layer.vectorFill
  if (op.effect === 'gradient') {
    demand(
      fill.style === 'linear' &&
        Math.abs((fill.angle ?? 0) - (op.angle ?? 90)) < 0.01 &&
        same(
          fill.colorStops.map((s) => [s.location, ...rgb(s.color)]),
          op.colors.map((c, i) => [i, ...c])
        ),
      'GRADIENT_DRIFT'
    )
  } else if (op.effect === 'shape') {
    const { width: w, height: h } = after.size
    const b = op.box ?? {
      left: Math.round(0.25 * w),
      right: Math.round(0.75 * w),
      top: Math.round(0.25 * h),
      bottom: Math.round(0.75 * h),
    }
    const path = layer.vectorMask.paths[0]
    demand(same(rgb(fill.color), op.colors[0]) && !path.open && path.knots.length === 4, 'SHAPE_DRIFT')
    for (const [i, k] of path.knots.entries()) {
      const [x, y] = k.points.slice(2, 4)
      demand(
        Math.abs(x - [b.left, b.right, b.right, b.left][i]) < 0.002 &&
          Math.abs(y - (i < 2 ? b.top : b.bottom)) < 0.002,
        'SHAPE_DRIFT'
      )
    }
  } else if (op.effect === 'blur') {
    const old = before.planes.get(op.id).row
    const filters = layer.placedLayer.filter.list
    demand(
      n.id === op.id &&
        old.embedded === n.embedded &&
        filters.length === old.smart + 1 &&
        filters.some(
          (f) =>
            f.enabled &&
            f.type === 'gaussian blur' &&
            f.filter.radius.units === 'Pixels' &&
            Math.abs(f.filter.radius.value - op.radius) < 0.001
        ),
      'FILTER_DRIFT'
    )
  } else demand(n.embedded && n.name === before.planes.get(op.id).row.name, 'EMBED_DRIFT')
}
export function verifyEdit(plan, after, meta) {
  const { ops, bindings, writable, before, e } = plan
  demand(
    after.size.width === meta.width &&
      after.size.height === meta.height &&
      Math.abs(after.dpi - meta.dpi) < 0.01,
    'FORMAT_DRIFT'
  )
  const changed = new Set(ops.map((o) => o.id).filter(Boolean))
  for (const l of before?.layers ?? []) {
    if (!changed.has(l.id)) demand(same(l, after.planes.get(l.id)?.row), 'PROTECTED_LAYER_CHANGED')
  }
  const retained = (ls) => ls.filter((l) => before?.planes.has(l.id) && !changed.has(l.id)).map((l) => l.id)
  if (before) demand(same(retained(before.layers), retained(after.layers)), 'STACK_DRIFT')
  const added = after.layers.filter((l) => !before?.planes.has(l.id))
  const addedPaths = ops.filter((o) => o.kind === 'path')
  demand(after.paths.length === (before?.paths.length ?? 0) + addedPaths.length, 'PATH_COUNT')
  for (const p of before?.paths ?? [])
    demand(
      same(
        p,
        after.paths.find((q) => q.name === p.name)
      ),
      'PATH_DRIFT'
    )
  for (const op of ops) {
    const l = op.id ? after.planes.get(op.id)?.row : added.find((l) => l.name === op.name)
    if (op.kind === 'path') {
      const knots = pathKnots(after.paths.find((p) => p.name === op.name))
      const expected = op.part.points.map((p) => [p.incoming, p.anchor, p.outgoing])
      demand(closeKnots(knots, expected), 'PATH_DRIFT')
      continue
    }
    if (op.kind === 'native') {
      const n = op.id ? (l ?? added.find((q) => q.kind === 'smart')) : l
      demand(
        n && n.kind === { gradient: 'fill', shape: 'shape', smart: 'smart', blur: 'smart' }[op.effect],
        'NATIVE_DRIFT'
      )
      verifyNative(op, n, after, before)
      demand(
        added.length === (op.id === n.id ? 0 : 1) && (!op.id || n.id === op.id || !after.planes.has(op.id)),
        'EXTRA_LAYER'
      )
      continue
    }
    demand(l, 'MISSING_LAYER')
    if (op.rgba) demand(same(l.box, op.box) && l.hash === planeHash(op.rgba), 'PIXEL_DRIFT')
    if (op.gray) verifyMask(after.planes.get(l.id).layer, op.gray, meta)
    if (op.id) {
      const old = before.planes.get(op.id).row
      const ignore = new Set([
        ...(op.rgba ? ['box', 'hash'] : []),
        ...(op.gray ? ['mask', 'maskMeta'] : []),
        ...(op.rename ? ['name'] : []),
        ...(op.opacity ? ['opacity'] : []),
        ...(op.visible !== undefined ? ['hidden'] : []),
      ])
      demand(
        [...new Set([...Object.keys(old), ...Object.keys(l)])].every(
          (k) => ignore.has(k) || same(old[k], l[k])
        ),
        'LAYER_DRIFT'
      )
    }
    if (op.kind === 'new') demand(l.clip === op.clip, 'CLIP_DRIFT')
    if (op.kind === 'meta') {
      const old = before.planes.get(l.id).row
      demand(
        old.hash === l.hash &&
          old.mask === l.mask &&
          (!op.rename || op.rename === l.name) &&
          (op.visible === undefined || op.visible === !l.hidden) &&
          (op.opacity === undefined || Math.abs(l.opacity * 100 - op.opacity) < 0.5),
        'META_DRIFT'
      )
      if (op.duplicate)
        demand(
          added.some((a) => a.name === op.duplicate && a.hash === l.hash),
          'COPY_DRIFT'
        )
      if (op.above)
        demand(
          after.layers.findIndex((a) => a.id === op.above) + 1 ===
            after.layers.findIndex((a) => a.id === l.id),
          'ORDER_DRIFT'
        )
    }
  }
  if (!ops.some((o) => o.kind === 'native'))
    demand(
      added.length ===
        Number(!before) + ops.filter((o) => ['group', 'new'].includes(o.kind) || o.duplicate).length,
      'EXTRA_LAYER'
    )
  if (!before)
    demand(
      added.filter((l) => l.kind === 'pixel' && !ops.some((o) => o.name === l.name)).length === 1,
      'NAME_CONFLICT'
    )
  if (e.group) {
    const g = added.find((l) => l.kind === 'group' && l.name === e.group)
    demand(g && e.layers.every((o) => added.find((l) => l.name === o.name)?.parent === g.id), 'GROUP_DRIFT')
  }
  for (const l of added)
    if (
      l.kind !== 'group' &&
      ops.some(
        (o) =>
          o.name === l.name || o.duplicate === l.name || (o.id && o.kind === 'native' && l.kind === 'smart')
      )
    )
      writable.push(l.id)
  for (const b of bindings) if (b.id === null) b.id = added.find((l) => l.name === b.name).id
  return {
    source: after.source,
    bindings,
    writable: writable.filter((id) => after.planes.has(id)),
    change: e.kind,
  }
}
