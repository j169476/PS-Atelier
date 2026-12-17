// Document-space, open cubic guides. Distances and transverse offsets are in
// pixels. t and across are normalized to arc length and local half-width.
import { pathGeometry } from './path.mjs'

function check(ok) {
  if (!ok) throw Error('INVALID_GUIDE')
}
const unit = (t) => Number.isFinite(t) && t >= 0 && t <= 1
const lerp = (a, b, t) => a + (b - a) * t
function segment(values, t) {
  let lo = 0,
    hi = values.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (t < values[mid][0]) hi = mid
    else lo = mid
  }
  return [lo, (t - values[lo][0]) / (values[hi][0] - values[lo][0])]
}
function normalize(x, y) {
  const d = Math.hypot(x, y)
  check(d > 1e-7)
  return [x / d, y / d]
}

export function strandGuide(part, widths) {
  const geometry = pathGeometry()
  const [curve] = geometry.transform([part]).parts
  check(!curve.closed)
  check(Array.isArray(widths) && widths.length >= 2 && widths.length <= 64)
  const envelope = Array.from(widths, (q, i) => {
    check(
      Array.isArray(q) && q.length === 2 && unit(q[0]) && Number.isFinite(q[1]) && q[1] >= 0 && q[1] <= 1024
    )
    check(i ? q[0] > widths[i - 1][0] : q[0] === 0)
    return q.slice()
  })
  check(envelope.at(-1)[0] === 1 && envelope.some((q) => q[1] > 0))
  const table = [],
    directions = []
  let length = 0
  for (const [x, y] of geometry.flatten([curve], 1 / 128)[0]) {
    if (table.length) {
      const [, a, b] = table.at(-1)
      const d = Math.hypot(x - a, y - b)
      if (d < 1e-6) continue
      directions.push([(x - a) / d, (y - b) / d])
      length += d
    }
    table.push([length, x, y])
  }
  check(length >= 1 && length <= 16384)
  // Bisect adjacent unit tangents so ornaments do not pop at chord boundaries.
  // A true reversal has no unique normal and needs a separate guide.
  const tangents = table.map((_, i) => {
    if (!i) return directions[0]
    if (i === directions.length) return directions.at(-1)
    const [a, b] = directions[i - 1],
      [c, d] = directions[i]
    return normalize(a + c, b + d)
  })
  function frame(t) {
    check(unit(t))
    const [i, f] = segment(table, t * length),
      [j, g] = segment(envelope, t)
    const [dx, dy] = normalize(...tangents[i].map((v, k) => lerp(v, tangents[i + 1][k], f)))
    const x = lerp(table[i][1], table[i + 1][1], f),
      y = lerp(table[i][2], table[i + 1][2], f)
    const width = lerp(envelope[j][1], envelope[j + 1][1], g)
    return { x, y, dx, dy, width }
  }
  function point(t, across = 0, offset = 0) {
    check(
      Number.isFinite(across) && Math.abs(across) <= 8 && Number.isFinite(offset) && Math.abs(offset) <= 2048
    )
    const { x, y, dx, dy, width } = frame(t)
    const d = width * 0.5 * across + offset
    return [x - dy * d, y + dx * d]
  }
  function stations(count, from = 0, to = 1) {
    check(Number.isInteger(count) && count >= 2 && count <= 4096 && unit(from) && unit(to) && to > from)
    return Array.from({ length: count }, (_, i) => {
      const t = i === count - 1 ? to : lerp(from, to, i / (count - 1))
      return { t, ...frame(t) }
    })
  }
  return { length, frame, point, stations }
}

// Random access. A new neighbour, a reorder or a different sample count
// must never advance a shared generator. Frame number is deliberately absent.
export function strokeSeed({ work, object, stroke, version }, channel) {
  const keys = [work, object, stroke, version, channel]
  check(keys.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 128))
  let h = 2166136261
  for (const key of keys) {
    h = Math.imul(h ^ key.length, 16777619)
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  }
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return (h ^ (h >>> 16)) >>> 0
}
