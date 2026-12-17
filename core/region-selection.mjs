import { pathGeometry } from './drawing/path.mjs'
import { check, checkBox, checkImage } from './region-pixels.mjs'
import { selectionSchema } from './region-schema.mjs'

// Exact horizontal area at eight heights per pixel. Keep edges half-open
// vertically so a vertex contributes once. Integrate spans with differences
// to avoid touching every interior pixel on every scan.
const steps = 8
function polygon(spec, height) {
  const line =
    spec.kind === 'polygon'
      ? spec.points
      : pathGeometry().flatten(
          [
            {
              closed: true,
              points: spec.knots.map(([incoming, anchor, outgoing]) => ({ incoming, anchor, outgoing })),
            },
          ],
          1 / 16
        )[0]
  const edges = []
  let budget = 8388608
  for (let i = 0; i < line.length; i++) {
    let p = line[i],
      q = line[(i + 1) % line.length]
    if (p[1] > q[1]) [p, q] = [q, p]
    const start = Math.max(0, Math.ceil(p[1] * steps - 0.5))
    const end = Math.min(height * steps, Math.ceil(q[1] * steps - 0.5))
    if (start >= end) continue
    check((budget -= end - start) >= 0, 'LIMIT_EXCEEDED')
    edges.push({ start, end, x: p[0], y: p[1], dx: q[0] - p[0], dy: q[1] - p[1] })
  }
  edges.sort((p, q) => q.start - p.start)
  const active = new Set()
  return (row, span) => {
    while (edges.length && edges.at(-1).start <= row) active.add(edges.pop())
    if (!active.size) return
    const hits = []
    for (const edge of active) {
      if (row >= edge.end) active.delete(edge)
      else hits.push(edge.x + edge.dx * (((row + 0.5) / steps - edge.y) / edge.dy))
    }
    hits.sort((a, b) => a - b)
    check(hits.length % 2 === 0)
    for (let k = 0; k < hits.length; k += 2) span(hits[k], hits[k + 1])
  }
}
function ellipse({ left, top, right, bottom }) {
  const rx = (right - left) / 2,
    ry = (bottom - top) / 2
  return (row, span) => {
    const v = ((row + 0.5) / steps - top - ry) / ry
    if (Math.abs(v) >= 1) return
    const extent = rx * Math.sqrt(1 - v * v)
    span(left + rx - extent, left + rx + extent)
  }
}
function raster({ width, height }, scan, mask) {
  const events = new Float64Array(width + 2)
  function edge(x, delta) {
    x = Math.max(0, Math.min(width, x))
    const i = Math.floor(x)
    events[i] += delta * (1 + i - x)
    events[i + 1] += delta * (x - i)
  }
  const span = (left, right) => {
    edge(left, 1)
    edge(right, -1)
  }
  for (let y = 0; y < height; y++) {
    events.fill(0)
    for (let k = 0; k < steps; k++) scan(y * steps + k, span)
    let coverage = 0
    for (let x = 0; x < width; x++) {
      coverage += events[x]
      mask[y * width + x] = Math.round(Math.max(0, Math.min(1, coverage / steps)) * 255)
    }
  }
}
function shape(image, spec) {
  const { width, height, data } = image
  const mask = new Uint8Array(width * height)
  if (spec.box) checkBox(image, spec.box)
  if (spec.kind === 'alpha') {
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3]
  } else if (spec.kind === 'color') {
    const {
      rgb: [r, g, b],
      tolerance = 0,
      softness = 0,
    } = spec
    for (let i = 0, k = 0; i < mask.length; i++, k += 4) {
      if (!data[k + 3]) continue
      const d = Math.sqrt((data[k] - r) ** 2 + (data[k + 1] - g) ** 2 + (data[k + 2] - b) ** 2) - tolerance
      if (d <= 0) mask[i] = 255
      else if (d < softness) mask[i] = Math.round(255 * (1 - d / softness))
    }
  } else if (spec.kind === 'polygon' || spec.kind === 'bezier') {
    raster(image, polygon(spec, height), mask)
  } else if (spec.kind === 'ellipse') {
    raster(image, ellipse(spec.box), mask)
  } else {
    const { left, top, right, bottom } = spec.box
    const w = right - left,
      n = w * (bottom - top)
    if (spec.kind === 'gray') check(spec.values.length === n)
    if (spec.kind === 'rle') check(spec.runs.reduce((v, [count]) => v + count, 0) === n)
    let run = 0,
      remaining = 0,
      value
    for (let y = top; y < bottom; y++) {
      let at = y * width + left
      if (spec.kind === 'rect') mask.fill(255, at, at + w)
      else if (spec.kind === 'gray') mask.set(spec.values.slice((y - top) * w, (y - top + 1) * w), at)
      else {
        const end = at + w
        while (at < end) {
          if (!remaining) [remaining, value] = spec.runs[run++]
          const length = Math.min(remaining, end - at)
          mask.fill(value, at, at + length)
          remaining -= length
          at += length
        }
      }
    }
  }
  return mask
}

// Sliding maximum/minimum over a square. Each index enters and leaves the
// monotone queue at most once per axis, independent of dilation radius.
function extrema(radius, maximize, size) {
  const queue = new Int32Array(size)
  return (src, dst, start, stride, n) => {
    let head = 0,
      tail = 0,
      end = 0
    for (let i = 0; i < n; i++) {
      while (head < tail && queue[head] < i - radius) head++
      while (end <= i + radius && end < n) {
        const v = src[start + end * stride]
        while (head < tail) {
          const last = src[start + queue[tail - 1] * stride]
          if (maximize ? last > v : last < v) break
          tail--
        }
        queue[tail++] = end++
      }
      dst[start + i * stride] = src[start + queue[head] * stride]
    }
  }
}
// A tent weight is linear on either side of its centre. Two prefix sums
// integrate both halves, including fractional radii and clipped borders.
function tent(radius, size) {
  const sum = new Float64Array(size + 1),
    moment = new Float64Array(size + 1),
    weights = new Float64Array(size)
  const reach = Math.ceil(radius),
    peak = radius + 1
  return (src, dst, start, stride, n, column) => {
    for (let i = 0; i < n; i++) {
      const v = src[start + i * stride]
      sum[i + 1] = sum[i] + v
      moment[i + 1] = moment[i] + v * i
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(i - reach, 0),
        b = Math.min(i + reach + 1, n)
      const distance =
        i * (sum[i] - sum[a]) - (moment[i] - moment[a]) + (moment[b] - moment[i]) - i * (sum[b] - sum[i])
      const weight = peak * (b - a) - ((i - a) * (i - a + 1) + (b - i - 1) * (b - i)) / 2
      // Keep the numerator through both passes. Rounding a normalized
      // intermediate to Float32 can push an exact half byte down by one.
      const value = peak * (sum[b] - sum[a]) - distance
      if (column === undefined) {
        dst[start + i * stride] = value
        weights[i] = weight
      } else dst[start + i * stride] = Math.round(value / (weight * weights[column]))
    }
  }
}
function modify({ width, height }, mask, spec) {
  const size = Math.max(width, height)
  function apply(pass, tmp) {
    // The shorter axis is at most 8192 pixels. Taking it second keeps
    // the moments of the first pass's integer numerators below 2^53.
    const short = Math.min(width, height)
    const step = width >= height ? 1 : width,
      stride = width >= height ? width : 1
    for (let j = 0; j < short; j++) pass(mask, tmp, j * stride, step, size)
    for (let i = 0; i < size; i++) pass(tmp, mask, i * step, stride, short, i)
  }
  if (spec.expand) apply(extrema(spec.expand, true, size), new Uint8Array(mask.length))
  if (spec.shrink) apply(extrema(spec.shrink, false, size), new Uint8Array(mask.length))
  if (spec.feather) {
    const Intermediate = Number.isInteger(spec.feather) ? Uint32Array : Float64Array
    apply(tent(spec.feather, size), new Intermediate(mask.length))
  }
  if (spec.inverse) for (let i = 0; i < mask.length; i++) mask[i] = 255 - mask[i]
  return mask
}

export function select(image, input) {
  checkImage(image)
  const spec = selectionSchema.parse(input)
  const mask = shape(image, spec)
  for (const { op, selection } of spec.combine ?? []) {
    const operand = modify(image, shape(image, selection), selection)
    for (let i = 0; i < mask.length; i++) {
      const a = mask[i],
        b = operand[i]
      mask[i] = op === 'add' ? Math.max(a, b) : Math.round((a * (op === 'cut' ? 255 - b : b)) / 255)
    }
  }
  return modify(image, mask, spec)
}
