// A2. All lengths in document pixels. Evaluate the same surface coordinates
// for both lights, including the stitched ornament and the pierced metal.
import { highlight as bell, oneSidedEdge as edge } from '../core/drawing/light.mjs'

const { abs, sin, cos, atan2, hypot, PI, max, min } = Math
const tau = 2 * PI
export const sat = (t) => min(1, max(0, t))
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const wrap = (x, period) => x - period * Math.round(x / period)
const stroke = (d, w) => sat(w + 0.55 - abs(d))
const pearl = [255, 245, 217]
const steel = [81, 86, 126]
const midnight = [24, 25, 52]
const moon = [183, 205, 243]
export const lights = [-1, 1]

// Two kinds of embroidery share one winding vine. Both thread and piping
// use the compressed surface coordinates, never their screen-space position.
function stitch(u, v) {
  const rim = 1 - abs(u),
    p = wrap(v, 198)
  let thread = max(
    stroke((rim - 0.028) * 320, 2),
    stroke((rim - 0.054) * 320, 0.75),
    stroke((rim - 0.122) * 320, 1.1)
  )
  const bead = hypot((rim - 0.087) * 320, wrap(v, 21))
  thread = max(thread, sat(3.4 - bead))
  if (rim < 0.135) return thread
  const x = abs(u) * 290
  const a = abs(p)
  // Split lozenges with four leaves and a bud on each end.
  const w = wrap(x - 117, 194)
  const b = atan2(p, w),
    r = hypot(w, p)
  const outline = abs(w) + a * 0.79
  thread = max(thread, stroke(outline - 75, 1.4), stroke(outline - 67, 0.65) * 0.72)
  const leaves = cos(b * 4) * 0.5 + 0.5
  const petals = stroke(r - 12 - leaves * 34, 1.4)
  thread = max(thread, petals, stroke(r - 9, 1.7), sat(5 - r), sat((7 + leaves * 26 - r) * 0.65) * 0.36)
  const dot = abs(abs(w) - 86) + a * 0.8
  thread = max(thread, sat(7 - dot), stroke(dot - 14, 1.2))
  // Smaller interstitial leaves.
  const q = abs(a - 99),
    h = abs(w)
  thread = max(thread, sat(9 - h - q), sat(6 - abs(h - q * 0.93) - 0.026 * (q - 24) ** 2))
  return thread
}
export function ribbon(x, y, side, paint) {
  const pale = side > 0,
    t = (y - 815) / 440
  const center = 1024 + side * (280 + 134 * (1 - cos(t * 1.23))) + 78 * sin(t * 2)
  const half = 295 + 57 * sin(t * 2.6 + side * 0.7) + 32 * sin(t * 4.1 + side) + 26 * cos(t * 1.2)
  const u = (x - center) / half
  if (abs(u) > 1.005) return
  const alpha = sat((1 - abs(u)) * half + 0.5)
  if (!alpha) return
  const f = u * 6.8 + t * 0.67 + 1.3 * sin(t * 1.9 + side * 0.6) * (1 - u * u) + side * 0.75
  const sweep = sin(u * 4.2 + t * 3.5)
  const g = f * 2.19 + t * 1.8 + 0.55 * sweep
  const curl = sin(t * 3.6 - side * u * 2.6 + 0.61)
  const d = (y - (pale ? 1420 : 430) + side * 165 * u + 85 * sin(2 * u)) * 0.73
  const turn = edge(d, 5 + 14 * (1 - u * u)) * bell(d, 92)
  const lip = bell(d + 9, 9)
  const crease = cos(f) * 0.49 + cos(g) * 0.24 + 0.12 * curl + 0.4 * turn
  const slope = sin(f) * 0.72 + sin(g) * 0.39 + 0.19 * sweep - 0.72 * lip + turn * 0.5
  const v = y + 33 * sin(u * 3.7 + t) + 15 * cos(g) + 25 * turn
  const weave = stitch(u + 0.038 * sin(f) * (1 - abs(u)), v)
  const grain = sin(1.86 * v + u * 10) * 0.014 + sin(u * 537 + v * 0.04) * 0.012
  const depth = sat(0.52 + crease * 0.6 + grain - 0.43 * turn - 0.49 * edge(abs(u) - 0.976, 0.024))
  const base = pale ? mix([162, 156, 194], [246, 241, 239], depth) : mix([13, 12, 35], [61, 62, 109], depth)
  const gold = abs(u) > 0.86 || !pale
  const color = gold
    ? mix([137, 84, 50], [250, 219, 150], sat(depth + 0.16))
    : mix([69, 76, 142], [153, 154, 201], depth)
  paint.base(base, alpha)
  paint.thread(color, weave * alpha * (gold ? 0.93 : 0.84))
  for (const side of lights) {
    const normal = side * slope
    const shadow = sat(0.16 - normal * 0.25 + turn * 0.35 + 0.12 * curl)
    const sheen = bell(normal - 0.49, 0.31) * (0.53 + 0.34 * depth) + lip * 0.3
    const bar = bell(normal - 0.61, 0.082) * (0.57 + 0.38 * cos(t * 5 + u * 2.8)) * (0.52 + 0.52 * depth)
    const broken = 0.5 + 0.5 * sin(f * 6 + v * 0.028)
    const scatter = weave * (0.28 + 0.34 * sin(g + v * 0.061) ** 2)
    paint.light(
      side,
      alpha,
      shadow * (pale ? 0.95 : 1.08),
      pale ? pearl : [183, 196, 253],
      sheen * (pale ? 0.82 : 0.47) * (1 - weave * 0.54),
      gold && weave > 0.5 ? pearl : [255, 250, 253],
      bar * (pale ? 0.79 : 0.52) * (0.64 + 0.36 * broken) + scatter * sheen
    )
  }
}

const silver = [164, 177, 206],
  ice = [249, 255, 255]
function metal(paint, alpha, angle, tilt, depth, tint = silver) {
  paint.base(mix(midnight, tint, sat(0.16 + 0.84 * depth)), alpha)
  for (const s of lights) {
    const facing = cos(angle) * s * 0.84 - sin(angle) * 0.54
    const n = tilt * facing
    const glint = bell(n - 0.66, 0.115) + 0.78 * bell(n + 0.42, 0.05) + 0.25 * bell(n - 0.1, 0.035)
    paint.light(
      s,
      alpha,
      0.62 * bell(n + 0.21, 0.26),
      moon,
      (0.18 + 0.68 * bell(n - 0.52, 0.37) + 0.44 * bell(n + 0.65, 0.21)) * depth,
      ice,
      glint + 0.18 * depth * bell(facing - 0.85, 0.1)
    )
  }
}

function gem(paint, alpha, x, y, r, theta) {
  // Cut crown with a translucent-looking well and cold reflected caustic.
  const facet = tau / 16
  const a = Math.round(theta / facet) * facet
  const delta = theta - a
  const z = r * cos(delta)
  const top = z < 0.62
  const split = abs(sin(delta)) * r > (1 - z) * 0.315
  const band = top ? 0.085 * cos(a * 5) : split ? 0.3 * cos(a * 7) : 0.2 * sin(a * 3)
  const deep = sat(0.31 + 0.57 * y + band + 0.14 * sin(8 * theta) * r)
  let body = mix([21, 20, 74], [57, 121, 211], deep)
  body = mix(body, [92, 252, 247], sat((y - 0.25) * 1.42 + band) * 0.93)
  const halo =
    stroke((z - 0.62) * 132, 0.7) * 0.66 + stroke((abs(sin(delta)) * r - (1 - z) * 0.315) * 82, 0.49) * 0.44
  // Sparse star inclusions in the stone, fixed when the lamp moves.
  const dust = bell(hypot(wrap(x * 130 + 12 * sin(y * 9), 31), wrap(y * 130 + 8 * sin(x * 13), 24)), 1.13)
  body = mix(body, [87, 233, 247], 0.43 * bell(r - 0.73, 0.112) * sat(y + 0.2))
  paint.base(mix(body, ice, sat(halo + (0.49 + 0.32 * sin(19 * x + 7 * y)) * dust)), alpha)
  for (const s of lights) {
    const n = s * x * 0.82 - y * 0.57
    const flash = bell(hypot(x - s * 0.36, y + 0.39), 0.135)
    const face = cos(a) * s * 0.82 - sin(a) * 0.57
    const shard = (split ? 0.82 : 0.24) * bell(face - 0.83, 0.12)
    paint.light(
      s,
      alpha,
      0.48 * bell(n + 0.29, 0.34),
      [103, 200, 255],
      0.63 * bell(n + 0.65, 0.26) + 0.38 * bell(n - 0.56, 0.18),
      ice,
      flash + bell(hypot(x - s * 0.53, y + 0.17), 0.044) + (top ? 0.36 * bell(n - 0.52, 0.061) : shard)
    )
  }
}

export function brooch(x, y, paint) {
  const dx = x - 1024,
    dy = y - 810,
    r = hypot(dx, dy),
    a = atan2(dy, dx)
  if (r > 391) return
  if (r < 130) return gem(paint, 1, dx / 130, dy / 130, r / 130, a)
  // Raised concentric fillets and dark recesses.
  for (const [center, half] of [
    [141, 11],
    [157, 5],
    [239, 7],
    [254, 8],
    [286, 6],
  ]) {
    if (abs(r - center) <= half) {
      const n = (r - center) / half
      return metal(paint, 1, a, n, sat(1 - n * n * 0.51), center === 157 ? [247, 205, 145] : silver)
    }
  }
  const sector = wrap(a, tau / 32)
  if (r > 262 && r < 280) {
    const radius = hypot(r - 271, sector * 271)
    if (radius < 8)
      return metal(paint, 1, a + atan2(sector * 271, r - 271), radius / 8, 1 - radius * 0.032, ice)
  }
  const spoke = wrap(a, tau / 8)
  const tip = abs(wrap(a, tau / 4)) < 0.4 ? 388 : 344
  const wedge = abs(sin(spoke)) * r
  const length = r * cos(spoke)
  const blade = (tip - length) * 0.203 - wedge
  if (r > 177 && blade > 0) {
    const n = (spoke > 0 ? 0.87 : -0.78) * (0.88 + 0.107 * sin(length * 0.066))
    const stripe = max(stroke(blade - 4, 1.3), stroke(blade - 8, 0.62))
    return metal(
      paint,
      sat(blade + 0.5),
      a + PI / 2,
      n,
      0.61 +
        0.16 * cos(length * 0.051) +
        stripe * 0.21 -
        0.34 * edge(4 - blade, 2) +
        0.21 * stroke(wedge, 0.83),
      stripe > 0.5 ? [244, 198, 134] : ice
    )
  }
  if (r < 232) {
    const groove = wrap(a + sin(((r - 162) / 72) * PI) * 0.049, tau / 40) * r
    return metal(paint, 1, a + PI / 2, sin(groove * 0.19), 0.51 + 0.26 * cos(groove * 0.28), silver)
  }
  if (r < 292)
    return metal(
      paint,
      1,
      a,
      0.44 * sin(r * 0.74),
      0.28 + 0.59 * stroke(r - 277, 1) + 0.43 * stroke(r - 265, 0.76),
      steel
    )
  // Openwork scallops between points, with an empty interior.
  const t = wrap(a - PI / 16, tau / 16)
  const d = hypot(r - 283, t * 242)
  if (d < 44.5 && d > 33.5)
    return metal(paint, sat(5.5 - abs(d - 39)), a + atan2(t * 242, r - 283), (d - 39) / 5, 0.87)
  const bead = hypot(r - 305, t * 302)
  if (bead < 9) return metal(paint, sat(9 - bead), a + atan2(t * 302, r - 305), bead / 9, 0.97, pearl)
}

export function pendant(x, y, paint) {
  const dx = x - 1024
  for (const [cy, w, h] of [
    [1215, 31, 48],
    [1283, 22, 41],
  ]) {
    const dy = y - cy
    const d = (hypot(dx / w, dy / h) - 1) * w
    if (abs(d) < 9) return metal(paint, sat(9 - abs(d)), atan2(dy, dx), d / 9, 0.88)
  }
  const t = (y - 1303) / 407
  if (t <= 0 || t >= 1) return
  const span = 272 * t ** 0.83 * Math.sqrt(1 - t) + 3
  const u = dx / span
  const d = span - abs(dx)
  const alpha = sat(d + 0.5)
  if (!alpha) return
  if (d < 7 || t < 0.12) return metal(paint, alpha, atan2((t - 0.64) * 91, dx), cos(d * 0.43), 0.92)
  const facet = abs(u) + 0.7 * t
  const cut = facet > 1.13 || t > 0.81 - 0.12 * abs(u)
  const seam = max(stroke((facet - 1.13) * 103, 0.86), stroke((t - 0.81 + 0.12 * abs(u)) * 211, 0.97))
  const pigment = mix([77, 102, 189], [104, 240, 236], sat(t - 0.12 + (cut ? 0.58 : 0)))
  paint.base(
    mix(pigment, ice, seam * 0.65),
    alpha * (0.29 + 0.17 * t + (cut ? 0.31 : 0) + 0.12 * abs(u) + 0.19 * seam)
  )
  for (const s of lights) {
    const n = u * s
    const beam = bell(n - 0.53, 0.093) * bell(t - 0.42, 0.13)
    const ray = bell(t - 0.79, 0.024) * bell(n + 0.15, 0.46)
    paint.light(
      s,
      alpha,
      0.32 * bell(n + 0.45, 0.25),
      moon,
      0.46 * bell(n - 0.48, 0.4),
      ice,
      beam + 0.72 * ray + seam * 0.48 + bell(d - 11, 2) * sat(0.5 + n)
    )
  }
}
