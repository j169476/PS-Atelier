import { demand, offset, trim } from './studio.mjs'
import { area } from './pixels.mjs'
// Translate the old centreline to the edited one along the dominant axis.
// Preserve premultiplied colour when resampling subpixel edge coverage.
export function warp(src, initial, knots, size, gain) {
  const line = (a) => a.map((k) => k[1])
  const first = line(initial),
    last = line(knots)
  demand(first.length === last.length && first.length > 1)
  const axis = Math.abs(first.at(-1)[0] - first[0][0]) >= Math.abs(first.at(-1)[1] - first[0][1]) ? 0 : 1
  const sign = Math.sign(first.at(-1)[axis] - first[0][axis])
  for (const a of [first, last])
    demand(
      a.every((p, i) => !i || (p[axis] - a[i - 1][axis]) * sign >= 1),
      'NON_MONOTONE'
    )
  let margin = 0
  for (let i = 0; i < first.length; i++) {
    for (let k = 0; k < 2; k++) {
      const delta = last[i][k] - first[i][k]
      margin = Math.max(margin, Math.abs(delta))
      for (const h of [0, 2])
        demand(Math.abs(knots[i][h][k] - initial[i][h][k] - delta) < 0.01, 'HANDLE_CHANGE')
    }
  }
  demand(margin > 0 && margin <= 160, 'SHIFT_LIMIT')
  margin = Math.ceil(margin * gain) + 2
  const b = src.box,
    box = {
      left: Math.max(0, b.left - margin),
      right: Math.min(size.width, b.right + margin),
      top: Math.max(0, b.top - margin),
      bottom: Math.min(size.height, b.bottom + margin),
    }
  const data = Buffer.alloc(area(box) * 4)
  const curve = last.map((p, i) => p.map((v, k) => first[i][k] + gain * (v - first[i][k])))
  const displacement = []
  for (let n = 0; n < (axis ? size.height : size.width); n++) {
    let i = 1
    while (i + 1 < curve.length && sign * (n - curve[i][axis]) > 0) i++
    const a = curve[i - 1],
      c = curve[i]
    let t = Math.max(0, Math.min(1, (n - a[axis]) / (c[axis] - a[axis])))
    t = t * t * (3 - 2 * t)
    displacement.push(a.map((v, k) => (1 - t) * (v - first[i - 1][k]) + t * (c[k] - first[i][k])))
  }
  for (let y = box.top; y < box.bottom; y++)
    for (let x = box.left; x < box.right; x++) {
      const [dx, dy] = displacement[axis ? y : x],
        u = x - dx,
        v = y - dy
      const X = Math.floor(u),
        Y = Math.floor(v)
      const total = [0, 0, 0, 0]
      for (let i = X; i <= X + 1; i++)
        for (let j = Y; j <= Y + 1; j++) {
          if (i < b.left || j < b.top || i >= b.right || j >= b.bottom) continue
          const k = offset(b, i, j),
            w = (1 - Math.abs(i - u)) * (1 - Math.abs(j - v)) * src.data[k + 3]
          for (let c = 0; c < 3; c++) total[c] += w * src.data[k + c]
          total[3] += w
        }
      if (total[3]) {
        const k = offset(box, x, y)
        for (let c = 0; c < 3; c++) data[k + c] = Math.round(total[c] / total[3])
        data[k + 3] = Math.round(total[3])
      }
    }
  return trim({ box, data })
}
