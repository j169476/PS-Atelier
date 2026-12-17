import { blend, check, checkImage, finish, interpolate } from './region-pixels.mjs'
import { warpSchema } from './region-schema.mjs'

const cross = (x, y, u, v) => x * v - y * u
const turn = ([x, y], [u, v], [a, b]) => cross(u - x, v - y, a - x, b - y)
function convex(q) {
  for (let i = 0; i < 4; i++) check(turn(q[i], q[(i + 1) % 4], q[(i + 2) % 4]) > 1e-8, 'INVALID_QUAD')
}

// Unit square to quadrilateral in homogeneous coordinates.
function projective(q) {
  convex(q)
  const [[x, y], [r, s], [u, v], [l, t]] = q
  const dx = x - r + u - l,
    dy = y - s + v - t,
    det = cross(r - u, s - v, l - u, t - v)
  const g = cross(dx, dy, l - u, t - v) / det,
    h = cross(r - u, s - v, dx, dy) / det
  return [r - x + g * r, l - x + h * l, x, s - y + g * s, t - y + h * t, y, g, h, 1]
}
function adjugate([a, b, c, d, e, f, g, h, i]) {
  return [
    e * i - f * h,
    c * h - b * i,
    b * f - c * e,
    f * g - d * i,
    a * i - c * g,
    c * d - a * f,
    d * h - e * g,
    b * g - a * h,
    a * e - b * d,
  ]
}
function perspective({ from, to }) {
  const m = projective(from),
    n = adjugate(projective(to))
  const [a, b, c, d, e, f, g, h, k] = m.map((_, i) => {
    const r = i - (i % 3),
      j = i % 3
    return m[r] * n[j] + m[r + 1] * n[j + 3] + m[r + 2] * n[j + 6]
  })
  return (x, y, p) => {
    const w = g * x + h * y + k
    if (w <= 0) return false
    p[0] = (a * x + b * y + c) / w
    p[1] = (d * x + e * y + f) / w
    return true
  }
}

function push({ pins, fixed = [] }, { width, height }) {
  const used = new Set(),
    dest = new Set()
  const key = ([x, y]) => x + ',' + y
  for (const [x, y] of [...fixed, ...pins.flatMap(({ from, to }) => [from, to])])
    check(x >= 0 && y >= 0 && x < width && y < height, 'INVALID_PIN')
  for (const { from, to } of pins) {
    check(!used.has(key(from)) && !dest.has(key(to)), 'INVALID_PIN')
    used.add(key(from))
    dest.add(key(to))
  }
  const locked = new Set()
  for (const p of fixed) {
    check(!used.has(key(p)) && !dest.has(key(p)), 'INVALID_PIN')
    used.add(key(p))
    locked.add(Math.floor(p[1]) * width + Math.floor(p[0]))
  }
  for (const { to } of pins) check(!locked.has(Math.floor(to[1]) * width + Math.floor(to[0])), 'INVALID_PIN')
  // Compactly supported inverse-distance interpolation. The identity term
  // ensures a smooth return to zero displacement at each outer radius.
  const maxRadius2 = Math.max(...pins.map((p) => p.radius ** 2))
  return (x, y, p) => {
    if (locked.has(Math.floor(y) * width + Math.floor(x))) return false
    let weight = 1,
      dx = 0,
      dy = 0
    for (const { from, to, radius } of pins) {
      const d2 = (x - to[0]) ** 2 + (y - to[1]) ** 2
      if (d2 >= radius * radius) continue
      if (d2 < 1e-20) {
        p[0] = from[0]
        p[1] = from[1]
        return true
      }
      const t = d2 / (radius * radius),
        w = (1 - t) ** 2 / t
      weight += w
      dx += w * (from[0] - to[0])
      dy += w * (from[1] - to[1])
    }
    if (!dx && !dy) return false
    for (const f of fixed) weight += maxRadius2 / ((x - f[0]) ** 2 + (y - f[1]) ** 2)
    p[0] = x + dx / weight
    p[1] = y + dy / weight
    return true
  }
}

function affine({ pivot, shift = [0, 0], rotate = 0, scale = [1, 1] }, { width, height }) {
  const [cx, cy] = pivot ?? [width / 2, height / 2],
    [sx, sy] = scale
  const angle = ((rotate % 360) * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle)
  const a = cos / sx,
    b = sin / sx,
    d = -sin / sy,
    e = cos / sy
  const inverse = (x, y, p) => {
    x -= cx + shift[0]
    y -= cy + shift[1]
    p[0] = cx + a * x + b * y
    p[1] = cy + d * x + e * y
    return true
  }
  // Integrate a reduced pixel's footprint with at most 4x4 sub-samples.
  const count = (x, y) => Math.min(4, Math.ceil(Math.hypot(x, y) - 1e-10))
  const nx = count(a, d),
    ny = count(b, e)
  const offsets = []
  if (nx * ny > 1)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const u = (x + 0.5) / nx - 0.5,
          v = (y + 0.5) / ny - 0.5
        offsets.push([a * u + b * v, d * u + e * v])
      }
  return { inverse, offsets }
}

function overlaps(a, b, c, d) {
  for (const k of [0, 1])
    if (Math.max(a[k], b[k]) < Math.min(c[k], d[k]) || Math.max(c[k], d[k]) < Math.min(a[k], b[k]))
      return false
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0
}
// A consistent positive Jacobian in every cell and a simple boundary rule
// out a folded mesh, including distant overlapping parts of the mesh.
function checkGrid({ points, rows, cols }) {
  check(points.length === rows * cols, 'INVALID_GRID')
  const boundary = []
  for (let i = 0; i < cols; i++) boundary.push(points[i])
  for (let j = 1; j < rows; j++) boundary.push(points[j * cols + cols - 1])
  for (let i = cols - 2; i >= 0; i--) boundary.push(points[(rows - 1) * cols + i])
  for (let j = rows - 2; j > 0; j--) boundary.push(points[j * cols])
  const n = boundary.length
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      check(!overlaps(boundary[i], boundary[i + 1], boundary[j], boundary[(j + 1) % n]), 'INVALID_GRID')
    }
}

function grid(spec, image, visit) {
  checkGrid(spec)
  const { points, rows, cols } = spec,
    { width, height } = image
  const dx = width / (cols - 1),
    dy = height / (rows - 1)
  let budget = 16 * width * height + points.length
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const index = j * cols + i
      const q = [points[index], points[index + 1], points[index + cols + 1], points[index + cols]]
      convex(q)
      const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q
      const bx = x1 - x0,
        by = y1 - y0,
        cx = x3 - x0,
        cy = y3 - y0
      const ex = x2 - x3 - bx,
        ey = y2 - y3 - by
      const left = Math.max(0, Math.floor(Math.min(x0, x1, x2, x3)))
      const right = Math.min(width, Math.ceil(Math.max(x0, x1, x2, x3)))
      const top = Math.max(0, Math.floor(Math.min(y0, y1, y2, y3)))
      const bottom = Math.min(height, Math.ceil(Math.max(y0, y1, y2, y3)))
      if (right <= left || bottom <= top) continue
      check((budget -= (right - left) * (bottom - top)) >= 0, 'LIMIT_EXCEEDED')
      // Solve p = B*u + C*v + E*u*v. Cross with B+E*v to eliminate u.
      // The positive-Jacobian root is unique. Use the numerically stable
      // form when b>0, also valid for parallelograms where a=0.
      const a = cross(ex, ey, cx, cy),
        jac = cross(bx, by, cx, cy)
      for (let y = top; y < bottom; y++)
        for (let x = left; x < right; x++) {
          const px = x + 0.5 - x0,
            py = y + 0.5 - y0
          const b = jac + cross(px, py, ex, ey),
            c = cross(px, py, bx, by)
          const disc = b * b - 4 * a * c
          if (disc <= 0) continue
          const root = Math.sqrt(disc)
          const v = b > 0 ? (-2 * c) / (b + root) : (root - b) / (2 * a)
          if (!(v >= -1e-9 && v <= 1 + 1e-9)) continue
          const ux = bx + ex * v,
            uy = by + ey * v
          const u = ((px - cx * v) * ux + (py - cy * v) * uy) / (ux * ux + uy * uy)
          if (u >= -1e-9 && u <= 1 + 1e-9) visit(y * width + x, (i + u) * dx, (j + v) * dy)
        }
    }
}

export function warp(image, input, mask) {
  checkImage(image, mask)
  const spec = warpSchema.parse(input)
  const { width, height, data: src } = image
  const data = new Uint8ClampedArray(src)
  const p = [0, 0],
    s = [0, 0, 0, 0],
    bicubic = spec.sampling !== 'bilinear'
  let offsets = [],
    inverse
  function visit(i, x, y) {
    const amount = mask ? mask[i] / 255 : 1
    if (!amount) return
    x -= 0.5
    y -= 0.5
    // The mesh has already clipped coverage at its boundary. Extend the
    // outer half-pixel to that boundary instead of fading its alpha twice.
    if (spec.kind === 'grid') {
      x = Math.max(0, Math.min(width - 1, x))
      y = Math.max(0, Math.min(height - 1, y))
    }
    if (offsets.length) {
      let a = 0,
        r = 0,
        g = 0,
        b = 0
      for (const offset of offsets) {
        interpolate(image, x + offset[0], y + offset[1], s, bicubic)
        a += s[3]
        r += s[0] * s[3]
        g += s[1] * s[3]
        b += s[2] * s[3]
      }
      finish(s, r, g, b, a, offsets.length)
    } else {
      if (Math.abs(x - (i % width)) < 1e-9 && Math.abs(y - Math.floor(i / width)) < 1e-9) {
        if (spec.kind === 'grid') for (let k = i * 4; k < i * 4 + 4; k++) data[k] = src[k]
        return
      }
      interpolate(image, x, y, s, bicubic, spec.kind === 'grid')
    }
    blend(data, i * 4, src, s, amount)
  }
  if (spec.kind === 'grid') {
    if (!mask) data.fill(0)
    else for (let i = 0; i < mask.length; i++) blend(data, i * 4, src, s, mask[i] / 255)
    grid(spec, image, visit)
  } else {
    let left = 0,
      top = 0,
      right = width,
      bottom = height
    if (spec.kind === 'affine') ({ inverse, offsets } = affine(spec, image))
    else if (spec.kind === 'push') {
      inverse = push(spec, image)
      left = Math.max(0, Math.floor(Math.min(...spec.pins.map((p) => p.to[0] - p.radius))))
      top = Math.max(0, Math.floor(Math.min(...spec.pins.map((p) => p.to[1] - p.radius))))
      right = Math.min(width, Math.ceil(Math.max(...spec.pins.map((p) => p.to[0] + p.radius))))
      bottom = Math.min(height, Math.ceil(Math.max(...spec.pins.map((p) => p.to[1] + p.radius))))
    } else inverse = perspective(spec)
    for (let y = top; y < bottom; y++)
      for (let x = left, i = y * width + left; x < right; x++, i++) {
        if (mask && !mask[i]) continue
        if (inverse(x + 0.5, y + 0.5, p)) visit(i, p[0], p[1])
        else if (spec.kind === 'perspective') visit(i, Infinity, Infinity)
      }
  }
  return { width, height, data }
}
