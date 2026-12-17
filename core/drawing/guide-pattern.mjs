// An unrolled, repeating RGBA pattern mapped to a tapered strip. Filter
// premultiplied colour at every level so transparent ink cannot tint edges.
function check(ok) {
  if (!ok) throw Error('INVALID_GUIDE_PATTERN')
}
const imageSize = (n, max) => Number.isInteger(n) && n > 0 && n <= max
function pyramid({ width, height, data }) {
  check(
    [width, height].every((n) => imageSize(n, 512) && (n & (n - 1)) === 0) &&
      data instanceof Uint8Array &&
      data.length === width * height * 4
  )
  let pixels = Float32Array.from(data, (v, i) => (i % 4 === 3 ? v : (v * data[i - (i % 4) + 3]) / 255))
  const levels = [{ width, height, pixels }]
  while (width > 1 || height > 1) {
    const w = Math.max(1, width / 2),
      h = Math.max(1, height / 2)
    const next = new Float32Array(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = 4 * (2 * y * width + 2 * x),
          u = width === 1 ? 0 : 4,
          v = height === 1 ? 0 : 4 * width
        for (let c = 0; c < 4; c++)
          next[(y * w + x) * 4 + c] =
            (pixels[i + c] + pixels[i + u + c] + pixels[i + v + c] + pixels[i + u + v + c]) / 4
      }
    levels.push({ width: w, height: h, pixels: next })
    width = w
    height = h
    pixels = next
  }
  return levels
}
function sample({ width, height, pixels }, u, v, out, i, weight) {
  const x = u * width - 0.5,
    y = Math.max(0, Math.min(height - 1, v * height - 0.5))
  const a = Math.floor(x),
    b = Math.floor(y),
    f = x - a,
    g = y - b
  const l = (a & (width - 1)) * 4,
    r = ((a + 1) & (width - 1)) * 4,
    t = b * width * 4,
    d = Math.min(height - 1, b + 1) * width * 4
  for (let c = 0; c < 4; c++) {
    const top = pixels[t + l + c] * (1 - f) + pixels[t + r + c] * f
    const bottom = pixels[d + l + c] * (1 - f) + pixels[d + r + c] * f
    out[i + c] += (top * (1 - g) + bottom * g) * weight
  }
}
export function guidePattern({
  width,
  height,
  texture,
  guide,
  from = 0,
  to = 1,
  repeat,
  phase = 0,
  edges = [-1, 1],
  occluder,
}) {
  check(
    [width, height].every((n) => imageSize(n, 2048)) &&
      Number.isFinite(repeat) &&
      repeat >= 0.01 &&
      repeat <= 512 &&
      Number.isFinite(phase) &&
      Math.abs(phase) <= 4096
  )
  check(
    Array.isArray(edges) &&
      edges.length === 2 &&
      edges[0] < edges[1] &&
      edges.every((x) => Number.isFinite(x) && Math.abs(x) <= 1)
  )
  check(occluder === undefined || (occluder instanceof Uint8Array && occluder.length === width * height))
  const levels = pyramid(texture)
  const n = Math.max(2, Math.min(4096, Math.ceil((guide.length * (to - from)) / 2) + 1))
  const rows = guide
    .stations(n, from, to)
    .map(({ t }, k) => edges.map((v, j) => [...guide.point(t, v), phase + (repeat * k) / (n - 1), j]))
  const rgba = new Uint8Array(width * height * 4)
  let left = width,
    top = height,
    right = 0,
    bottom = 0
  for (const row of rows)
    for (const [x, y] of row) {
      left = Math.min(left, Math.max(0, Math.floor(x)))
      top = Math.min(top, Math.max(0, Math.floor(y)))
      right = Math.max(right, Math.min(width, Math.ceil(x)))
      bottom = Math.max(bottom, Math.min(height, Math.ceil(y)))
    }
  if (right <= left || bottom <= top) return rgba
  const stride = (right - left) * 2
  const out = new Float32Array(stride * (bottom - top) * 8)
  let budget = 32 * 1024 * 1024
  function triangle([x, y, u, v], [x1, y1, u1, v1], [x2, y2, u2, v2]) {
    const ax = x1 - x,
      ay = y1 - y,
      bx = x2 - x,
      by = y2 - y
    const det = ax * by - ay * bx
    if (Math.abs(det) < 1e-8) return
    const xa = Math.max(left, Math.floor(Math.min(x, x1, x2))),
      xb = Math.min(right, Math.ceil(Math.max(x, x1, x2)))
    const ya = Math.max(top, Math.floor(Math.min(y, y1, y2))),
      yb = Math.min(bottom, Math.ceil(Math.max(y, y1, y2)))
    if (xa >= xb || ya >= yb) return
    check((budget -= (xb - xa) * (yb - ya)) >= 0)
    const texels = (q, r) => Math.hypot(q * by - r * ay, r * ax - q * bx) / Math.abs(det)
    const lod = Math.min(
      levels.length - 1,
      Math.log2(Math.max(1, texture.width * texels(u1 - u, u2 - u), texture.height * texels(v1 - v, v2 - v)))
    )
    const low = Math.floor(lod),
      mix = lod - low
    for (let j = ya * 2; j < yb * 2; j++)
      for (let k = xa * 2; k < xb * 2; k++) {
        const dx = k * 0.5 + 0.25 - x,
          dy = j * 0.5 + 0.25 - y
        const a = (dx * by - dy * bx) / det,
          b = (ax * dy - ay * dx) / det
        if (a < -1e-8 || b < -1e-8 || a + b > 1 + 1e-8) continue
        const s = u + a * (u1 - u) + b * (u2 - u),
          t = v + a * (v1 - v) + b * (v2 - v)
        const i = 4 * ((j - 2 * top) * stride + k - 2 * left)
        // Last segment wins at folded crossings, including bare cloth.
        out.fill(0, i, i + 4)
        sample(levels[low], s, t, out, i, 1 - mix)
        if (mix) sample(levels[low + 1], s, t, out, i, mix)
      }
  }
  for (let i = 1; i < rows.length; i++) {
    const [a, b] = rows[i - 1],
      [c, d] = rows[i]
    triangle(a, b, c)
    triangle(c, b, d)
  }
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const k = y * width + x,
        p = 8 * ((y - top) * stride + x - left)
      const sum = (i) => out[i] + out[i + 4] + out[i + 4 * stride] + out[i + 4 * stride + 4]
      const a = sum(p + 3)
      const alpha = Math.round(a * 0.25 * (1 - (occluder?.[k] ?? 0) / 255))
      if (!alpha) continue
      rgba[4 * k + 3] = alpha
      for (let c = 0; c < 3; c++) rgba[4 * k + c] = Math.min(255, Math.round((sum(p + c) * 255) / a))
    }
  return rgba
}
