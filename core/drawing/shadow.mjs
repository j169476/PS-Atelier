// A document-space coverage mask casts a shadow onto a second, independent
// receiver. Interpolate two blur radii along a specified direction, then clip.
// Transparent padding prevents pigment at a canvas edge from wrapping around.
function check(v) {
  if (!v) throw Error('INVALID_SHADOW')
}
const vector = (v, n, min, max) =>
  Array.isArray(v) &&
  v.length === n &&
  Array.from(v).every((x) => Number.isInteger(x) && x >= min && x <= max)
function box(src, dest, width, height, r, horizontal) {
  const count = horizontal ? height : width,
    length = horizontal ? width : height
  const stride = horizontal ? 1 : width,
    div = 2 * r + 1
  for (let j = 0; j < count; j++) {
    const start = horizontal ? j * width : j
    let sum = 0
    for (let i = 0; i < Math.min(length, r + 1); i++) sum += src[start + i * stride]
    for (let i = 0; i < length; i++) {
      dest[start + i * stride] = sum / div
      if (i >= r) sum -= src[start + (i - r) * stride]
      if (i + r + 1 < length) sum += src[start + (i + r + 1) * stride]
    }
  }
}
function soften(mask, width, height, r) {
  if (!r) return mask
  const pixels = Float32Array.from(mask),
    scratch = new Float32Array(mask.length)
  for (let k = 0; k < 3; k++) {
    box(pixels, scratch, width, height, r, true)
    box(scratch, pixels, width, height, r, false)
  }
  return pixels
}
export function castShadowPlane({ width, height, caster, receiver, offset, from, to, radii, opacity, rgb }) {
  check(vector([width, height], 2, 1, 2048))
  check([caster, receiver].every((m) => m instanceof Uint8Array && m.length === width * height))
  check([offset, from, to].every((p) => vector(p, 2, -4096, 4096)))
  check(
    vector(radii, 2, 0, 96) && radii[0] <= radii[1] && vector(opacity, 2, 0, 255) && vector(rgb, 3, 0, 255)
  )
  const dx = to[0] - from[0],
    dy = to[1] - from[1],
    den = dx * dx + dy * dy
  check(den > 0)
  const near = soften(caster, width, height, radii[0])
  const far = radii[0] === radii[1] ? near : soften(caster, width, height, radii[1])
  const result = new Uint8Array(caster.length * 4)
  for (let y = 0; y < height; y++) {
    const v = y - offset[1]
    if (v < 0 || v >= height) continue
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        u = x - offset[0]
      if (u < 0 || u >= width || !receiver[i]) continue
      const j = v * width + u
      const t = Math.min(1, Math.max(0, ((x + 0.5 - from[0]) * dx + (y + 0.5 - from[1]) * dy) / den))
      const a = near[j] + (far[j] - near[j]) * t
      const strength = opacity[0] + (opacity[1] - opacity[0]) * t
      const alpha = Math.round((a * strength * receiver[i]) / 65025)
      if (!alpha) continue
      result.set(rgb, 4 * i)
      result[4 * i + 3] = alpha
    }
  }
  return result
}
