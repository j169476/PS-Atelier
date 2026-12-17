// Ordered, document-coordinate paint recipes. Pixel planes are straight RGBA.
import { z } from 'zod'
import { pathGeometry } from './drawing/path.mjs'
import { inkEngine } from './drawing/ink.mjs'
import { width, height, area, intersection } from './pixels.mjs'
import { rect } from './contracts.mjs'
const u = z.number().min(0).max(1),
  byte = z.int().min(0).max(255)
const coord = z.number().min(0).max(4096)
const point = z.tuple([coord, coord])
export const label = z
  .string()
  .min(1)
  .max(52)
  .regex(/^[^\u0000-\u001f\\/]+$/)
export const uid = z.string().regex(/^[a-z][a-z0-9_-]{0,35}$/)
export const color = z.tuple([byte, byte, byte])
export const guide = z
  .array(z.tuple([point, point, point]))
  .min(2)
  .max(24)
const curve = (v) =>
  z
    .array(z.tuple([u, v]))
    .min(2)
    .max(24)
export const tip = z.strictObject({
  angle: z.number().min(-180).max(180).default(0),
  scatter: u.default(0),
  slope: u.default(0),
  speed: curve(u).optional(),
  pressure: curve(u).optional(),
  wet: u.default(0),
  pickup: u.default(0),
  paper: z.array(z.array(byte).min(2).max(64)).min(2).max(64).optional(),
  texture: z.array(z.array(byte).min(2).max(64)).min(2).max(64).optional(),
})
export const pen = z.strictObject({
  widths: curve(z.number().min(0).max(48)),
  ink: z.strictObject({
    id: uid,
    renderer: z.literal('ink-v1'),
    seed: z.int().min(0).max(4294967295),
    hardness: u,
    aspect: z.number().min(0.25).max(1),
    spacing: z.number().min(0.25).max(8),
    opacity: u,
    flow: curve(u),
    grain: u,
    colors: z
      .array(z.tuple([u, byte, byte, byte]))
      .min(2)
      .max(24),
  }),
  tip: tip.optional(),
})
const state = { mode: z.enum(['paint', 'erase']).default('paint'), clip: rect.optional() }
export const stroke = pen.extend({ ...state, type: z.literal('ink'), knots: guide })
export const region = z.strictObject({
  box: rect,
  shape: z.enum(['ellipse', 'rect']).default('rect'),
  feather: z.number().min(0).max(512).default(0),
  inverse: z.boolean().default(false),
  combine: z.enum(['add', 'cut', 'intersect']).default('add'),
})
export const mask = z.array(region).min(1).max(8)
export const wash = z.strictObject({
  ...state,
  type: z.literal('wash'),
  box: rect,
  axis: z.enum(['x', 'y', 'radial']),
  stops: z
    .array(z.tuple([u, byte, byte, byte, byte]))
    .min(2)
    .max(12),
})
export const recipe = z
  .array(z.discriminatedUnion('type', [stroke, wash]))
  .min(1)
  .max(48)
export function demand(ok, reason = 'INVALID_RECIPE') {
  if (!ok) throw Error(reason)
}
export function boxOK(b, size) {
  return (
    width(b) > 0 &&
    height(b) > 0 &&
    b.left >= 0 &&
    b.top >= 0 &&
    b.right <= size.width &&
    b.bottom <= size.height
  )
}
export const union = (a, b) =>
  a
    ? {
        left: Math.min(a.left, b.left),
        top: Math.min(a.top, b.top),
        right: Math.max(a.right, b.right),
        bottom: Math.max(a.bottom, b.bottom),
      }
    : { ...b }
export const offset = (b, x, y) => 4 * ((y - b.top) * width(b) + x - b.left)
const clamp = (x) => Math.min(1, Math.max(0, x))
export function selection(regions, size) {
  for (const r of regions) demand(boxOK(r.box, size))
  const result = new Uint8Array(size.width * size.height)
  for (const { box: b, feather: f, inverse, shape, combine } of regions) {
    const rx = width(b) / 2,
      ry = height(b) / 2
    for (let y = 0, i = 0; y < size.height; y++)
      for (let x = 0; x < size.width; x++, i++) {
        const dx = Math.abs(x + 0.5 - b.left - rx),
          dy = Math.abs(y + 0.5 - b.top - ry)
        const d =
          shape === 'ellipse'
            ? (1 - Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2)) * Math.min(rx, ry)
            : Math.min(rx - dx, ry - dy)
        const k = f ? clamp(d / f) : Number(d >= 0)
        const a = inverse ? 1 - k : k
        result[i] = Math.round(
          combine === 'add' ? Math.max(255 * a, result[i]) : result[i] * (combine === 'cut' ? 1 - a : a)
        )
      }
  }
  return result
}
export function pathPart(knots, size) {
  const points = knots.map(([incoming, anchor, outgoing]) => {
    const q = (s) =>
      s.map((v, i) => {
        demand(v >= 0 && v <= (i ? size.height : size.width))
        return Math.round(v * 16) / 16
      })
    const a = q(anchor),
      b = q(incoming),
      c = q(outgoing)
    return {
      kind: b.some((v, i) => v !== a[i] || c[i] !== a[i]) ? 'smooth' : 'corner',
      anchor: a,
      incoming: b,
      outgoing: c,
    }
  })
  return { closed: false, points }
}
export function prepare(s, size) {
  if (s.clip) demand(boxOK(s.clip, size))
  if (s.type === 'wash') {
    demand(
      boxOK(s.box, size) &&
        s.stops[0][0] === 0 &&
        s.stops.at(-1)[0] === 1 &&
        s.stops.every(([x], i) => !i || x > s.stops[i - 1][0])
    )
    return {
      box: s.box,
      paint(b) {
        const out = new Uint8Array(area(b) * 4)
        for (let y = b.top; y < b.bottom; y++)
          for (let x = b.left; x < b.right; x++) {
            const a = (x + 0.5 - s.box.left) / width(s.box),
              v = (y + 0.5 - s.box.top) / height(s.box)
            const t = s.axis === 'x' ? a : s.axis === 'y' ? v : clamp(Math.hypot(a * 2 - 1, v * 2 - 1))
            const i = s.stops.findIndex((p, k) => k && p[0] >= t),
              lo = s.stops[i - 1],
              hi = s.stops[i]
            for (let c = 0; c < 4; c++)
              out[offset(b, x, y) + c] = Math.round(
                lo[c + 1] + ((hi[c + 1] - lo[c + 1]) * (t - lo[0])) / (hi[0] - lo[0])
              )
          }
        return out
      },
    }
  }
  const part = pathPart(s.knots, size)
  const line = pathGeometry().flatten([part], 1 / 16)[0]
  const pad = Math.max(...s.widths.map((p) => p[1])) * (0.5 + (s.tip?.scatter ?? 0) * 0.5) + 2
  let b
  for (const [x, y] of line)
    b = union(b, {
      left: Math.max(0, Math.floor(x - pad)),
      top: Math.max(0, Math.floor(y - pad)),
      right: Math.min(size.width, Math.ceil(x + pad)),
      bottom: Math.min(size.height, Math.ceil(y + pad)),
    })
  const engine = inkEngine(line, s.widths, s.ink, b, { studio: true, tip: s.tip })
  return { box: b, paint: (r) => engine.pen(r).advance(1) }
}
export function trim({ data, box }) {
  let left = box.right,
    right = box.left,
    top = box.bottom,
    bottom = box.top
  for (let y = box.top, i = 3; y < box.bottom; y++)
    for (let x = box.left; x < box.right; x++, i += 4) {
      if (!data[i]) continue
      left = Math.min(left, x)
      right = Math.max(right, x + 1)
      top = Math.min(top, y)
      bottom = y + 1
    }
  demand(right > left, 'EMPTY_OUTPUT')
  const b = { left, top, right, bottom },
    out = Buffer.alloc(area(b) * 4)
  for (let y = top; y < bottom; y++)
    out.set(data.subarray(offset(box, left, y), offset(box, right, y)), offset(b, left, y))
  for (let i = 0; i < out.length; i += 4) if (!out[i + 3]) out.fill(0, i, i + 3)
  return { data: out, box: b }
}
export function compose(size, steps, base = null, tile = 256) {
  demand(Number.isInteger(tile) && tile >= 32 && tile <= 1024)
  const ops = recipe.parse(steps)
  const keys = ops.filter((s) => s.type === 'ink').map((s) => s.ink.id)
  demand(new Set(keys).size === keys.length, 'DUPLICATE_STROKE')
  let box = base?.box,
    cost = 0
  const items = ops.map((s) => {
    const item = prepare(s, size)
    const b = s.clip ? intersection(item.box, s.clip) : item.box
    demand(b && boxOK(b, size))
    box = union(box, b)
    demand((cost += area(b)) <= 48 * 1024 * 1024, 'PAINT_BUDGET')
    return { ...item, b, s }
  })
  demand(boxOK(box, size) && area(box) <= 12 * 1024 * 1024)
  const data = Buffer.alloc(area(box) * 4)
  if (base) {
    demand(base.data.length === area(base.box) * 4 && boxOK(base.box, size))
    for (let y = base.box.top; y < base.box.bottom; y++)
      data.set(
        base.data.subarray(offset(base.box, base.box.left, y), offset(base.box, base.box.right, y)),
        offset(box, base.box.left, y)
      )
  }
  for (const { b, s, paint } of items)
    for (let top = b.top; top < b.bottom; top += tile)
      for (let left = b.left; left < b.right; left += tile) {
        const r = { left, top, right: Math.min(left + tile, b.right), bottom: Math.min(top + tile, b.bottom) }
        const d = paint(r)
        for (let y = top, j = 0; y < r.bottom; y++)
          for (let x = left; x < r.right; x++, j += 4) {
            if (!d[j + 3]) continue
            const k = offset(box, x, y),
              a = d[j + 3] / 255,
              old = data[k + 3] / 255
            if (s.mode === 'erase') {
              data[k + 3] = Math.round(data[k + 3] * (1 - a))
              continue
            }
            const v = a + old * (1 - a),
              blend = (s.tip?.pickup ?? 0) * old
            for (let c = 0; c < 3; c++)
              data[k + c] = Math.round(
                ((d[j + c] * (1 - blend) + data[k + c] * blend) * a + data[k + c] * old * (1 - a)) / v
              )
            data[k + 3] = Math.round(v * 255)
          }
      }
  return trim({ box, data })
}
