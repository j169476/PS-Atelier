// Reference implementation for Q05. Sample cubic polynomials densely and
// integrate bilinear alpha along normals. Does not use the outline compiler.
import assert from 'node:assert/strict'
function stationTable({ points, closed }) {
  let length = 0
  const intervals = []
  for (let i = 0; i < points.length - 1 + Number(closed); i++) {
    const first = points[i],
      next = points[(i + 1) % points.length]
    const a = first.anchor,
      d = next.anchor,
      b = first.outgoing ?? a,
      c = next.incoming ?? d
    const count = first.outgoing || next.incoming ? 8192 : 1
    let prev = a
    for (let k = 1; k <= count; k++) {
      const t = k / count,
        s = 1 - t
      const p = a.map((x, j) => x * s ** 3 + 3 * b[j] * s * s * t + 3 * c[j] * s * t * t + d[j] * t ** 3)
      const dx = p[0] - prev[0],
        dy = p[1] - prev[1],
        size = Math.hypot(dx, dy)
      if (size)
        intervals.push({ from: prev, x: dx / size, y: dy / size, start: length, stop: (length += size) })
      prev = p
    }
  }
  return (t) => {
    const d = t * length,
      span = intervals.find((s) => s.stop >= d)
    const offset = d - span.start
    return [span.from[0] + offset * span.x, span.from[1] + offset * span.y, -span.y, span.x]
  }
}
const samples = [
  Array.from({ length: 19 }, (_, i) => (i + 1) / 20),
  Array.from({ length: 19 }, (_, i) => (i + 1) / 20),
  [0.12, 0.25, 0.35, 0.5, 0.65, 0.8, 0.9],
  [0.06, 0.14, 0.22, 0.48, 0.52, 0.8, 0.88, 0.94],
  [0.1, 0.25, 0.4, 0.5, 0.8, 0.9],
  [0.07, 0.28, 0.43, 0.5, 0.57, 0.72, 0.93],
  [0.06, 0.12, 0.18, 0.31, 0.37, 0.43, 0.56, 0.62, 0.68, 0.81, 0.87, 0.93],
  [0.25, 0.5, 0.75],
]
export function measure(op, index, rgba) {
  const locate = stationTable(op.center)
  const alpha = (x, y) => rgba[4 * (y * 1024 + x) + 3] / 255
  const interp = (x, y) => {
    const i = Math.floor(x - 0.5),
      j = Math.floor(y - 0.5),
      u = x - 0.5 - i,
      v = y - 0.5 - j
    return (
      (1 - v) * ((1 - u) * alpha(i, j) + u * alpha(i + 1, j)) +
      v * ((1 - u) * alpha(i, j + 1) + u * alpha(i + 1, j + 1))
    )
  }
  return samples[index].map((t) => {
    const [x, y, nx, ny] = locate(t)
    const k = op.widths.findIndex((p) => p[0] >= t)
    const [a, w] = op.widths[k - 1],
      [b, z] = op.widths[k]
    const goal = w + ((z - w) * (t - a)) / (b - a)
    const r = Math.ceil(goal / 2 + 3)
    let width = 0
    for (let j = -r * 16; j < r * 16; j++) {
      const d = (j + 0.5) / 16
      width += interp(x + d * nx, y + d * ny) / 16
    }
    const error = Math.abs(width - goal)
    assert.ok(
      error <= Math.max(1, goal * 0.05),
      'Q05 ' + index + ' at ' + t + ' goal ' + goal + ' actual ' + width
    )
    return { t, goal: +goal.toFixed(3), width: +width.toFixed(3), error: +error.toFixed(3) }
  })
}
// Check coverage independently of the vector path, including bridges across
// negative space. Every example consists of a single connected stroke.
export function topology(data, i) {
  const active = new Set()
  for (let p = 0; p < data.length; p += 4) if (data[p + 3] >= 16) active.add(p / 4)
  const count = active.size
  assert.ok(count > 0)
  const queue = [active.values().next().value]
  active.delete(queue[0])
  while (queue.length) {
    const p = queue.pop()
    for (const d of [-1025, -1024, -1023, -1, 1, 1023, 1024, 1025])
      if (active.delete(p + d)) queue.push(p + d)
  }
  assert.equal(active.size, 0, 'disconnected stroke ' + i)
  const sentinels = [
    [],
    [],
    [
      [120, 602, 255],
      [116, 602, 0],
      [167, 557, 0],
    ],
    [
      [380, 580, 255],
      [330, 610, 0],
      [450, 529, 0],
    ],
    [
      [635, 565, 0],
      [636, 565, 255],
      [900, 565, 255],
      [903, 565, 0],
    ],
    [
      [232, 827, 255],
      [232, 774, 0],
      [232, 878, 0],
    ],
    [
      [530, 820, 0],
      [529, 736, 255],
      [610, 810, 255],
      [478, 770, 0],
    ],
    [
      [717, 831, 255],
      [737, 831, 255],
      [746, 831, 0],
      [725, 824, 0],
    ],
  ][i]
  for (const [x, y, value] of sentinels)
    assert.equal(data[(y * 1024 + x) * 4 + 3], value, 'sample ' + i + ' at ' + x + ',' + y)
  return { connectedPixels: count, sentinels: sentinels.length }
}
export function localEdit(before, after) {
  let changed = 0,
    left = 1024,
    top = 1024,
    right = 0,
    bottom = 0,
    middle = 0
  for (let y = 0; y < 1024; y++)
    for (let x = 0; x < 1024; x++) {
      const p = (y * 1024 + x) * 4,
        q = p + 192 * 4096
      const a = before.readUInt32BE(p),
        b = y < 832 ? after.readUInt32BE(q) : 0
      if (x >= 350 && x < 600 && a & 255) middle++
      if (a !== b) {
        changed++
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y + 1)
      }
    }
  assert.ok(after.subarray(0, 192 * 4096).every((n) => !n))
  assert.ok(
    changed > 0 && left >= 640 && middle > 4000,
    'tail support ' + JSON.stringify({ changed, left, middle })
  )
  return { changed, left, top, right, bottom, protectedMiddlePixels: middle }
}
