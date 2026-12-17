import { boxSchema, check, checkBox, checkImage } from './region-pixels.mjs'

export { selectionSchema, warpSchema, repairSchema } from './region-schema.mjs'
export { select } from './region-selection.mjs'
export { warp } from './region-warp.mjs'
export { repair } from './region-repair.mjs'

// Integrate source pixel overlap in integer units of 1/sx by 1/sy.
// Even a non-integral reduction tiles the exact half-open source rectangle.
function average({ width, data }, left, top, right, bottom, sx, sy, out, i) {
  let a = 0,
    r = 0,
    g = 0,
    b = 0
  for (let y = Math.floor(top / sy); y * sy < bottom; y++) {
    const h = Math.min(bottom, (y + 1) * sy) - Math.max(top, y * sy)
    for (let x = Math.floor(left / sx); x * sx < right; x++) {
      const w = Math.min(right, (x + 1) * sx) - Math.max(left, x * sx)
      const k = (y * width + x) * 4
      const weight = w * h * data[k + 3]
      a += weight
      r += data[k] * weight
      g += data[k + 1] * weight
      b += data[k + 2] * weight
    }
  }
  out[i + 3] = Math.round(a / ((right - left) * (bottom - top)))
  if (out[i + 3]) {
    out[i] = Math.round(r / a)
    out[i + 1] = Math.round(g / a)
    out[i + 2] = Math.round(b / a)
  }
}

export function sample(image, position, radius = 0) {
  checkImage(image)
  check(Array.isArray(position) && position.length === 2 && position.every(Number.isInteger))
  const [x, y] = position,
    { width, height } = image
  check(
    x >= 0 && x < width && y >= 0 && y < height && Number.isInteger(radius) && radius >= 0 && radius <= 262144
  )
  const out = [0, 0, 0, 0]
  average(
    image,
    Math.max(0, x - radius),
    Math.max(0, y - radius),
    Math.min(width, x + radius + 1),
    Math.min(height, y + radius + 1),
    1,
    1,
    out,
    0
  )
  return out
}

export function view(image, box, maxEdge = Math.max(image.width, image.height)) {
  checkImage(image)
  const { left, top, right, bottom } = boxSchema.parse(box)
  checkBox(image, box)
  check(Number.isSafeInteger(maxEdge) && maxEdge > 0)
  const w = right - left,
    h = bottom - top,
    scale = Math.min(1, maxEdge / Math.max(w, h))
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale))
  const data = new Uint8ClampedArray(4 * width * height)
  for (let y = 0; y < height; y++) {
    const t = top * height + y * h
    for (let x = 0; x < width; x++) {
      const l = left * width + x * w
      average(image, l, t, l + w, t + h, width, height, data, (y * width + x) * 4)
    }
  }
  return { width, height, data }
}
