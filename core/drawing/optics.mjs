// All inputs and outputs use straight RGBA8. Interpolation and diffusion
// operate on premultiplied sRGB. Outside the plane is transparent black.
function check(ok) {
  if (!ok) throw Error('INVALID_OPTICS')
}
function plane(width, height, data) {
  check([width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 2048))
  check(data instanceof Uint8Array && data.length === width * height * 4)
}

// Source-over without a matte, for constructing transparent sampling fields.
export function overPlane({ width, height, back, front }) {
  plane(width, height, back)
  plane(width, height, front)
  const out = new Uint8Array(front.length)
  for (let i = 0; i < out.length; i += 4) {
    const a = front[i + 3],
      b = back[i + 3] * (1 - a / 255)
    out[i + 3] = Math.round(a + b)
    if (out[i + 3])
      for (let j = 0; j < 3; j++) out[i + j] = Math.round((a * front[i + j] + b * back[i + j]) / (a + b))
  }
  return out
}

// Three separable box passes. Fixed divisor throughout, including at an
// image edge. Never borrow a neighbouring layer to pad a transparent border.
function box(a, b, n, lines, step, stride, radius) {
  const inv = 1 / (2 * radius + 1)
  for (let line = 0; line < lines; line++)
    for (let c = 0; c < 4; c++) {
      const base = line * stride + c
      let total = 0
      for (let j = 0; j < Math.min(n, radius + 1); j++) total += a[base + j * step]
      for (let j = 0, i = base; j < n; j++, i += step) {
        b[i] = total * inv
        if (j >= radius) total -= a[i - radius * step]
        if (j + radius + 1 < n) total += a[i + (radius + 1) * step]
      }
    }
}
export function blurPlane({ width, height, data, radius }) {
  plane(width, height, data)
  check(Number.isInteger(radius) && radius >= 0 && radius <= 64)
  const out = new Uint8Array(data.length)
  if (!radius) {
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) out.set(data.subarray(i, i + 4), i)
    return out
  }
  const a = new Float32Array(data.length),
    b = new Float32Array(data.length)
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]
    a[i + 3] = alpha
    for (let c = 0; c < 3; c++) a[i + c] = data[i + c] * alpha
  }
  for (let j = 0; j < 3; j++) {
    box(a, b, width, height, 4, 4 * width, radius)
    box(b, a, height, width, 4 * width, 4, radius)
  }
  for (let i = 0; i < a.length; i += 4) {
    const alpha = a[i + 3]
    if (alpha < 0.5) continue
    out[i + 3] = Math.round(alpha)
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.max(0, Math.round(a[i + c] / alpha)))
  }
  return out
}

// The destination mask and offsets are local to the crop. Sample the
// entire source, including pixels outside the destination footprint.
export function displacePlane({ width, height, data, left, top, mask, dx, dy, columns, rows }) {
  plane(width, height, data)
  check(
    [left, top, columns, rows].every(Number.isInteger) &&
      left >= 0 &&
      top >= 0 &&
      columns > 0 &&
      rows > 0 &&
      left + columns <= width &&
      top + rows <= height
  )
  check(mask instanceof Uint8Array && mask.length === columns * rows)
  check([dx, dy].every((field) => field instanceof Float32Array && field.length === mask.length))
  const out = new Uint8Array(data.length)
  for (let j = 0, k = 0; j < rows; j++)
    for (let i = 0; i < columns; i++, k++) {
      if (!mask[k]) continue
      check(Math.abs(dx[k]) <= 2048 && Math.abs(dy[k]) <= 2048)
      const x = left + i + dx[k],
        y = top + j + dy[k],
        u = Math.floor(x),
        v = Math.floor(y)
      let r = 0,
        g = 0,
        b = 0,
        a = 0
      for (let h = 0; h < 2; h++)
        for (let w = 0; w < 2; w++) {
          if (u + w < 0 || v + h < 0 || u + w >= width || v + h >= height) continue
          const p = 4 * ((v + h) * width + u + w)
          const weight = (w ? x - u : 1 - (x - u)) * (h ? y - v : 1 - (y - v)) * data[p + 3]
          r += weight * data[p]
          g += weight * data[p + 1]
          b += weight * data[p + 2]
          a += weight
        }
      const p = 4 * ((top + j) * width + left + i)
      out[p + 3] = Math.round((a * mask[k]) / 255)
      if (out[p + 3]) {
        out[p] = Math.round(r / a)
        out[p + 1] = Math.round(g / a)
        out[p + 2] = Math.round(b / a)
      }
    }
  return out
}

// Lens profile in normalized coordinates. A taper of zero gives an
// ellipse. Faceted shoulders bend a second image of the silhouette inward.
export function pendantField({ cx, cy, rx, ry, taper = 0.55, power = 0.48 }) {
  check(
    [cx, cy, rx, ry, power, taper].every(Number.isFinite) &&
      cx >= 0 &&
      cy >= 0 &&
      cx <= 2048 &&
      cy <= 2048 &&
      rx >= 2 &&
      ry >= 2 &&
      rx <= 512 &&
      ry <= 512 &&
      power >= 0 &&
      power <= 1 &&
      taper >= 0 &&
      taper <= 0.9
  )
  const left = Math.floor(cx - 1.35 * rx) - 1,
    top = Math.floor(cy - ry) - 1
  const columns = Math.ceil(cx + 1.35 * rx) - left + 1,
    rows = Math.ceil(cy + ry) - top + 1
  const mask = new Uint8Array(columns * rows),
    dx = new Float32Array(mask.length),
    dy = new Float32Array(mask.length)
  for (let j = 0, k = 0; j < rows; j++)
    for (let i = 0; i < columns; i++, k++) {
      const x = (left + i + 0.5 - cx) / rx,
        y = (top + j + 0.5 - cy) / ry
      const u = x / (1 + taper * y)
      const r = Math.hypot(u, y)
      const edge = Math.min(rx, ry) * (1 - r)
      if (edge <= -0.5) continue
      mask[k] = Math.round(255 * Math.min(1, edge + 0.5))
      const bevel = Math.min(1, Math.max(0, (r - 0.73) / 0.24))
      dx[k] = rx * power * (-x * (0.64 + 0.3 * r) + 1.37 * u * bevel)
      dy[k] = ry * power * (-(y - 0.18) * 0.58 + 0.81 * y * bevel + 0.13 * u * u)
    }
  return { left, top, columns, rows, mask, dx, dy }
}
