import { z } from 'zod'

const axis = 262144
const edge = z.int().min(0).max(axis)
export const boxSchema = z.strictObject({ left: edge, top: edge, right: edge, bottom: edge })
const coord = z.number().min(-axis).max(axis)
export const point = z.tuple([coord, coord])
export const byte = z.int().min(0).max(255)

export function check(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Error(code)
}
export function checkImage({ width, height, data }, mask) {
  check([width, height].every((v) => Number.isInteger(v) && v > 0 && v <= axis))
  const n = width * height
  check(n <= 64 * 1024 * 1024, 'LIMIT_EXCEEDED')
  const bytes = (b) => b instanceof Uint8Array || b instanceof Uint8ClampedArray
  check(bytes(data) && data.length === 4 * n)
  if (mask !== undefined) check(bytes(mask) && mask.length === n)
}
export function checkBox({ width, height }, { left, top, right, bottom }) {
  check(right > left && bottom > top && right <= width && bottom <= height)
}

// Samples are straight RGBA floats. Accumulate weighted channels in premultiplied
// space and divide only once, just before returning to straight values.
export function finish(out, r, g, b, a, weight = 1) {
  if (a <= 0) return out.fill(0)
  out[0] = r / a
  out[1] = g / a
  out[2] = b / a
  out[3] = a / weight
  return out
}
export function blend(data, offset, original, s, amount) {
  if (!amount) return
  const a = original[offset + 3] * (1 - amount)
  const b = Math.min(255, s[3]) * amount
  const total = a + b
  data[offset + 3] = Math.round(total + 1e-10)
  if (!data[offset + 3]) {
    data.fill(0, offset, offset + 3)
    return
  }
  for (let c = 0; c < 3; c++)
    data[offset + c] = Math.round(
      (original[offset + c] * a + Math.max(0, Math.min(255, s[c])) * b) / total + 1e-10
    )
}
function cubic(x) {
  return x <= 1 ? 1 + x * x * (1.5 * x - 2.5) : -0.5 * (x - 1) * (x - 2) * (x - 2)
}
// x and y here are pixel indices (integer at pixel centre). The infinite
// background is transparent black. Reuse caller's scratch tuple per pixel.
export function interpolate({ width, height, data }, x, y, out, bicubic = false, extend = false) {
  const lo = bicubic ? 1 : 0
  if (!(x > -1 - lo && y > -1 - lo && x < width + lo && y < height + lo)) return out.fill(0)
  const xi = Math.floor(x),
    yi = Math.floor(y)
  if (xi === x && yi === y && x >= 0 && y >= 0 && x < width && y < height) {
    const i = 4 * (y * width + x)
    for (let c = 0; c < 4; c++) out[c] = data[i + c]
    return out
  }
  let r = 0,
    g = 0,
    b = 0,
    a = 0
  // A mesh already delimits the destination. Its cubic taps beyond a
  // canvas edge must repeat that edge to preserve even a flat 50% matte.
  const endY = extend ? yi + lo + 1 : Math.min(yi + lo + 1, height - 1),
    endX = extend ? xi + lo + 1 : Math.min(xi + lo + 1, width - 1)
  for (let t = extend ? yi - lo : Math.max(yi - lo, 0); t <= endY; t++) {
    const dy = Math.abs(t - y),
      wy = bicubic ? cubic(dy) : 1 - dy,
      row = width * (extend ? Math.max(0, Math.min(height - 1, t)) : t)
    for (let l = extend ? xi - lo : Math.max(xi - lo, 0); l <= endX; l++) {
      const dx = Math.abs(l - x),
        k = 4 * (row + (extend ? Math.max(0, Math.min(width - 1, l)) : l))
      const w = wy * (bicubic ? cubic(dx) : 1 - dx) * data[k + 3]
      r += data[k] * w
      g += data[k + 1] * w
      b += data[k + 2] * w
      a += w
    }
  }
  return finish(out, r, g, b, a)
}
