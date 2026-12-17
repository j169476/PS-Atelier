import { blend, check, checkImage, finish, interpolate } from './region-pixels.mjs'
import { repairSchema } from './region-schema.mjs'

// Maintain a vertical moving sum per column, then slide horizontally.
// Scratch space depends on row width only, not image area or brush radius.
function neighborhood({ width, height, data }, radius, mask, visit) {
  const columns = new Float64Array(width * 4),
    s = [0, 0, 0, 0]
  function row(y, sign) {
    if (y < 0 || y >= height) return
    for (let i = y * width * 4, j = 0; j < columns.length; i += 4, j += 4) {
      const a = sign * data[i + 3]
      for (let c = 0; c < 3; c++) columns[j + c] += data[i + c] * a
      columns[j + 3] += a
    }
  }
  for (let y = 0; y < Math.min(radius, height); y++) row(y, 1)
  const sum = [0, 0, 0, 0]
  function column(x, sign) {
    if (x < 0 || x >= width) return
    for (let c = 0; c < 4; c++) sum[c] += sign * columns[4 * x + c]
  }
  for (let y = 0; y < height; y++) {
    row(y - radius - 1, -1)
    row(y + radius, 1)
    const h = Math.min(height, y + radius + 1) - Math.max(0, y - radius)
    sum.fill(0)
    for (let x = 0; x < Math.min(radius, width); x++) column(x, 1)
    for (let x = 0; x < width; x++) {
      column(x - radius - 1, -1)
      column(x + radius, 1)
      const i = y * width + x
      if (!mask[i]) continue
      const w = Math.min(width, x + radius + 1) - Math.max(0, x - radius)
      visit(i, finish(s, sum[0], sum[1], sum[2], sum[3], w * h))
    }
  }
}

function drag(source, x, y, dx, dy, steps, s) {
  let a = 0,
    r = 0,
    g = 0,
    b = 0,
    n = 0
  for (let j = 0; j <= steps; j++) {
    const u = x - (dx * j) / steps,
      v = y - (dy * j) / steps
    if (u < 0 || v < 0 || u > source.width - 1 || v > source.height - 1) break
    interpolate(source, u, v, s)
    a += s[3]
    r += s[0] * s[3]
    g += s[1] * s[3]
    b += s[2] * s[3]
    n++
  }
  return finish(s, r, g, b, a, n)
}

// Weighted least-squares plane for the difference between donor and intact
// pixels at the rim. Center the moments online for large document offsets.
// A single line or sample only constrains the gradient along that line or
// the constant term, respectively. No visible rim falls back to a patch.
function correction() {
  const mean = [0, 0, 0],
    sx = [0, 0, 0],
    sy = [0, 0, 0]
  let weight = 0,
    mx = 0,
    my = 0,
    xx = 0,
    xy = 0,
    yy = 0
  function add(x, y, src, dst, k) {
    const w = src[3] * dst[k + 3]
    if (!w) return
    const u = x - mx,
      v = y - my
    weight += w
    mx += (u * w) / weight
    my += (v * w) / weight
    xx += w * u * (x - mx)
    xy += w * u * (y - my)
    yy += w * v * (y - my)
    for (let c = 0; c < 3; c++) {
      const d = dst[k + c] - src[c]
      mean[c] += ((d - mean[c]) * w) / weight
      sx[c] += u * (d - mean[c]) * w
      sy[c] += v * (d - mean[c]) * w
    }
  }
  function solve() {
    const det = xx * yy - xy * xy
    for (let c = 0; c < 3; c++) {
      const a = sx[c],
        b = sy[c]
      if (det > 1e-9 * (xx + yy) ** 2) {
        sx[c] = (a * yy - b * xy) / det
        sy[c] = (b * xx - a * xy) / det
      } else {
        sx[c] = a / (xx + yy || 1)
        sy[c] = b / (xx + yy || 1)
      }
    }
    return (x, y, s) => {
      for (let c = 0; c < 3; c++) s[c] += mean[c] + (x - mx) * sx[c] + (y - my) * sy[c]
    }
  }
  return { add, solve }
}

function heal(target, source, mask, count, dx, dy, visit) {
  const { width, height, data } = target
  const seen = new Uint8Array(mask.length),
    queue = new Uint32Array(count)
  const s = [0, 0, 0, 0]
  // Disconnected patches may sit under different lighting.
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue
    const fit = correction()
    queue[0] = i
    seen[i] = 1
    let end = 1
    function adjacent(j) {
      if (seen[j]) return
      if (mask[j]) {
        queue[end++] = j
        seen[j] = 1
        return
      }
      const x = j % width,
        y = Math.floor(j / width)
      const u = x - dx,
        v = y - dy
      if (u >= 0 && u <= width - 1 && v >= 0 && v <= height - 1)
        fit.add(x, y, interpolate(source, u, v, s), data, j * 4)
    }
    for (let k = 0; k < end; k++) {
      const j = queue[k]
      if (j % width) adjacent(j - 1)
      if (j % width < width - 1) adjacent(j + 1)
      if (j >= width) adjacent(j - width)
      if (j + width < mask.length) adjacent(j + width)
    }
    const adjust = fit.solve()
    for (let k = 0; k < end; k++) {
      const j = queue[k],
        x = j % width,
        y = Math.floor(j / width)
      interpolate(source, x - dx, y - dy, s)
      adjust(x, y, s)
      visit(j, s)
    }
  }
}

// Small opaque holes only. Solve the discrete Laplace equation on each
// connected hole with fixed surrounding samples. No source pixels inside
// the hole seed the reconstruction. Cap work and reject unanchored edges.
function fillHoles({ width: w, height: h, data }, mask, count, visit) {
  check(count <= 65536, 'LIMIT_EXCEEDED')
  const offsets = new Uint32Array(count),
    map = new Int32Array(mask.length)
  let n = 0
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      check(i >= w && i < w * (h - 1) && i % w !== 0 && i % w !== w - 1, 'OPEN_BOUNDARY')
      offsets[n] = i
      map[i] = ++n
    }
  const field = new Float64Array(count * 3),
    constant = new Float64Array(count * 3),
    peers = new Int32Array(4 * count).fill(-1)
  for (let j = 0; j < count; j++) {
    const i = offsets[j]
    let k = j * 4
    for (const q of [i - 1, i + 1, i - w, i + w]) {
      if (map[q]) peers[k++] = 3 * (map[q] - 1)
      else {
        check(data[4 * q + 3] === 255, 'TRANSPARENT_BOUNDARY')
        for (let c = 0; c < 3; c++) constant[3 * j + c] += data[4 * q + c]
      }
    }
  }
  const iterations = Math.min(1600, Math.floor(24e6 / count))
  let error = Infinity
  for (let t = 0; t < iterations && error > 0.002; t++) {
    error = 0
    for (let j = 0; j < count; j++)
      for (let c = 0; c < 3; c++) {
        const i = j * 3 + c
        let sum = constant[i]
        for (let k = j * 4; k < j * 4 + 4 && peers[k] >= 0; k++) sum += field[peers[k] + c]
        const delta = 1.86 * (sum / 4 - field[i])
        field[i] += delta
        error = Math.max(error, Math.abs(delta))
      }
  }
  check(error <= 0.002, 'FILL_DID_NOT_CONVERGE')
  for (let j = 0; j < count; j++) visit(offsets[j], [field[3 * j], field[3 * j + 1], field[3 * j + 2], 255])
}

export function repair(target, source, input, mask) {
  check(mask !== undefined)
  checkImage(target, mask)
  checkImage(source)
  const { width, height, data: original } = target
  check(width === source.width && height === source.height)
  const {
    kind,
    strength = kind === 'mix' ? 0.5 : 1,
    shift: [dx, dy] = [0, 0],
    radius = 2,
  } = repairSchema.parse(input)
  const steps = Math.max(1, Math.min(64, Math.ceil(Math.hypot(dx, dy))))
  let count = 0
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      count++
      if (kind !== 'smudge' && (dx || dy)) {
        const u = (i % width) - dx,
          v = Math.floor(i / width) - dy
        check(u >= 0 && u <= width - 1 && v >= 0 && v <= height - 1, 'SOURCE_OUT_OF_BOUNDS')
      }
    }
  if (kind === 'smudge') check(count * (steps + 1) <= 268435456, 'LIMIT_EXCEEDED')
  const data = new Uint8ClampedArray(original)
  const output = { width, height, data }
  if (!strength || !count) return output

  function apply(i, s) {
    let amount = (mask[i] / 255) * strength
    if (kind === 'patch' || kind === 'heal') {
      // Source-over for patches. A transparent donor never erases the base.
      amount *= s[3] / 255
      s[3] = 255
    }
    blend(data, i * 4, original, s, amount)
  }
  if (kind === 'inpaint') fillHoles(source, mask, count, apply)
  else if (kind === 'heal') heal(target, source, mask, count, dx, dy, apply)
  else if (kind === 'blur' || kind === 'sharpen') {
    neighborhood(source, radius, mask, (i, s) => {
      if (kind === 'sharpen') {
        for (let c = 0; c < 3; c++) s[c] = 2 * source.data[4 * i + c] - s[c]
        s[3] = source.data[4 * i + 3]
      }
      apply(i, s)
    })
  } else {
    const s = [0, 0, 0, 0]
    for (let i = 0; i < mask.length; i++)
      if (mask[i]) {
        const x = i % width,
          y = Math.floor(i / width)
        if (kind === 'smudge') drag(source, x, y, dx, dy, steps, s)
        else {
          interpolate(source, x - dx, y - dy, s)
          if (kind === 'dodge' || kind === 'burn') {
            const factor = kind === 'dodge' ? 2 : 0.5
            for (let c = 0; c < 3; c++) s[c] *= factor
          }
        }
        apply(i, s)
      }
  }
  return output
}
