import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLive } from './build-live.mjs'
import { directionalRim, highlight, oneSidedEdge } from '../core/drawing/light.mjs'
import { castShadowPlane } from '../core/drawing/shadow.mjs'
import { lights, mix, sat, ribbon, brooch, pendant } from './a2-materials.mjs'

const N = 2048,
  count = N * N
const { max, min, abs, cos, sin, hypot, atan2, PI } = Math
const loop = (x, n) => x - Math.round(x / n) * n
const petals = [
  [1755, 143, 120, 0.56],
  [1692, 367, 89, 0.25],
  [1911, 306, 174, -0.37],
  [189, 1749, 123, 0.12],
  [57, 1951, 183, 0.48],
  [398, 1930, 104, 0.6],
  [1635, 575, 79, 2.28, true],
  [1798, 712, 65, 1.34, true],
  [1593, 765, 57, -0.7, true],
  [242, 389, 73, 0.06, true],
  [179, 574, 57, -1.2, true],
  [1249, 1805, 62, 0.22, true],
  [1354, 1915, 78, -1.14, true],
  [371, 1519, 63, 0.61, true],
  [615, 1639, 82, -0.62, true],
]
function blossom(x, y, [cx, cy, r, rotation, loose], paint) {
  const dx = (x - cx) / r,
    dy = (y - cy) / r
  const a = atan2(dy, dx) - rotation
  const arm = loose ? 0 : (Math.round((a * 5) / (2 * PI)) * 2 * PI) / 5
  const u = dx * cos(rotation + arm) + dy * sin(rotation + arm)
  const v = dy * cos(rotation + arm) - dx * sin(rotation + arm)
  const t = loose ? 0.5 + 0.5 * u : u
  if (!loose && hypot(dx, dy) < 0.105) {
    paint.base(mix([244, 143, 55], [255, 230, 164], 0.5 + 0.5 * cos(a * 7)), 1)
    for (const s of lights)
      paint.light(
        s,
        1,
        0,
        [255, 241, 123],
        0.32,
        [255, 255, 200],
        0.9 * highlight(hypot(dx - s * 0.035, dy + 0.046), 0.025)
      )
    return
  }
  if (t <= 0 || t >= 1.04) return
  const w = v + 0.067 * sin(t * 4 + arm)
  const crease = highlight(w, 0.087)
  const breadth = loose ? 0.43 : 0.344
  const radius = 1 - (t * 1.96 - 1.02) ** 2 - (w / breadth) ** 2 * (1.7 - t)
  const lip = highlight(w, 0.056) * 0.22
  const alpha = !loose && hypot(dx, dy) < 0.24 ? 1 : sat((radius - lip) * r * 0.139 + 0.5)
  if (!alpha) return
  const ridge = sat(0.46 + t * 0.61 - 0.15 * cos(w * 11) - 0.11 * crease - 0.08 * sin(arm))
  const veins = cos(atan2(w, t + 0.1) * 49 + sin(t * 8))
  let color = mix([171, 56, 110], [255, 235, 233], sat(ridge - 0.18 * (1 - t) + veins * 0.04))
  color = mix(color, [255, 245, 213], oneSidedEdge(0.17 - radius + lip, 0.14) * 0.85)
  if (!loose) {
    const rho = hypot(dx, dy),
      ray = loop(a, 0.31416) * rho * r
    const thread = 0.277 + 0.066 * sin(7 * (a - loop(a, 0.31416)))
    const seed = hypot(ray, (rho - thread) * r)
    if (seed < 3.1 || rho < 0.091) color = [248, 171, 51]
    if ((abs(ray) < 0.87 && rho < thread && rho > 0.07) || seed < 1.45) color = [255, 240, 178]
  }
  paint.base(color, alpha)
  for (const s of lights) {
    const n = (s * cos(rotation + arm) - sin(rotation + arm)) * 0.4 + w * 1.2 * s
    paint.light(
      s,
      alpha,
      0.24 * sat(0.5 - n),
      [255, 246, 216],
      0.67 * highlight(n - 0.42, 0.46) * t,
      [255, 253, 238],
      0.73 * highlight(radius - lip - 0.06, 0.061) * sat(0.5 + n)
    )
  }
}

function put(dst, i, color, opacity) {
  if (opacity <= 0) return
  dst[i * 4] = color[0]
  dst[i * 4 + 1] = color[1]
  dst[i * 4 + 2] = color[2]
  dst[i * 4 + 3] = opacity * 255
}

function windowLight(x, y, s) {
  const u = (x - 1024) * s
  const a = abs(loop(u + 0.282 * y + 163, 814))
  const b = abs(loop(y - 0.31 * u + 83, 975))
  const r = 53 + (44 * y) / N
  const strut = max(oneSidedEdge(96 - a, r), oneSidedEdge(89 - b, r))
  const fade = sat(0.27 + (0.37 * y) / N - (0.28 * u) / N)
  return 0.44 * fade + strut * 0.59
}

// Only painted alpha casts a shadow. Clip the silk to the desk and the
// clasp to the desk or silk, with a separate receiver for the blossoms.
function shadows(masks) {
  const { cloth, pin, flowers } = masks
  const empty = () => new Uint8Array(count)
  const desk = empty(),
    underPin = empty(),
    underFlowers = empty()
  for (let i = 0; i < count; i++) {
    underFlowers[i] = 255 - flowers[i]
    underPin[i] = (underFlowers[i] * (255 - pin[i])) / 255
    desk[i] = (underPin[i] * (255 - cloth[i])) / 255
  }
  function project(s) {
    const out = new Uint8ClampedArray(count * 4)
    for (const [caster, receiver, height] of [
      [cloth, desk, 1],
      [pin, underPin, 0.67],
      [flowers, underFlowers, 0.42],
    ]) {
      const shadow = castShadowPlane({
        width: N,
        height: N,
        caster,
        receiver,
        offset: s ? [Math.round(-57 * s * height), Math.round(55 * height)] : [0, 5],
        from: [0, 270],
        to: [0, 1800],
        radii: s ? [Math.round(16 * height), Math.round(42 * height)] : [5, 5],
        opacity: s ? [121, 93] : [159, 159],
        rgb: [36, 22, 56],
      })
      for (let i = 0; i < count; i++) {
        const a = shadow[4 * i + 3]
        if (a > out[4 * i + 3]) put(out, i, [36, 22, 56], a / 255)
      }
    }
    return out
  }
  function rim(s) {
    const out = new Uint8ClampedArray(count * 4)
    for (const [mask, occluder, reach] of [
      [cloth, underPin, 3.7],
      [pin, underFlowers, 2.3],
      [flowers, null, 2],
    ]) {
      const edge = directionalRim({
        width: N,
        height: N,
        mask,
        occluder: occluder ? occluder.map((v) => 255 - v) : empty(),
        light: [s, -0.68],
        reach,
      })
      for (let i = 0; i < count; i++)
        if (edge[i]) {
          const w = 0.22 + 0.77 * highlight(sin((i % N) * 0.021 + Math.floor(i / N) * 0.024), 0.53)
          put(out, i, [255, 248, 213], (edge[i] * w) / 255)
        }
    }
    return out
  }
  return { project, rim }
}
// Pressure-shaped finishing strokes, mirrored with the key light. Each
// glint keeps a separate native path and an ink-v1 replay recipe.
export function glints(side) {
  const sign = side < 0 ? '左 · ' : '右 · '
  const p = ([dx, y]) => [1024 + side * dx, y]
  return [
    ['银缘', [119, 584], [198, 624], [253, 699], [255, 798], 5.5, 0.73],
    ['晶弧', [15, 705], [72, 707], [105, 741], [113, 781], 7.8, 0.42],
    ['水痕', [44, 1404], [66, 1439], [86, 1509], [79, 1564], 4.7, 0.67],
  ].map(([name, start, a, b, end, w, hardness], i) => ({
    name: sign + name,
    part: {
      closed: false,
      points: [
        { kind: 'corner', anchor: p(start), incoming: p(start), outgoing: p(a) },
        { kind: 'corner', anchor: p(end), incoming: p(b), outgoing: p(end) },
      ],
    },
    widths: [
      [0, 0],
      [0.18, w * 0.43],
      [0.37, w],
      [0.65, w * 0.32],
      [0.86, w * 0.43],
      [1, 0],
    ],
    ink: {
      id: (side < 0 ? 'west-' : 'east-') + i,
      renderer: 'ink-v1',
      seed: 471 + i,
      hardness,
      aspect: 0.85,
      spacing: 0.45,
      opacity: 0.95,
      flow: [
        [0, 0.03],
        [0.35, 0.42],
        [0.6, 0.018],
        [0.85, 0.16],
        [1, 0.02],
      ],
      grain: 0.12,
      colors: [
        [0, 140, 217, 255],
        [0.31, 255, 255, 246],
        [0.65, 255, 240, 209],
        [1, 121, 186, 255],
      ],
    },
  }))
}

export function materialCard() {
  const plane = () => new Uint8ClampedArray(count * 4)
  const paper = plane(),
    night = plane(),
    silk = plane(),
    thread = plane(),
    metal = plane(),
    glass = plane(),
    bloom = plane()
  const masks = { cloth: new Uint8Array(count), pin: new Uint8Array(count), flowers: new Uint8Array(count) }
  const passes = {}
  for (const s of lights) passes[s] = { shade: plane(), wide: plane(), narrow: plane(), lattice: plane() }
  let i, layer, mask
  const paint = {
    base(rgb, alpha) {
      put(layer, i, rgb, alpha)
      mask[i] = layer[4 * i + 3]
    },
    thread(rgb, alpha) {
      thread[i * 4 + 3] = 0
      put(thread, i, rgb, alpha)
    },
    light(s, a, shade, rgb, wide, tint, narrow) {
      const p = passes[s]
      p.shade[i * 4 + 3] = p.wide[i * 4 + 3] = p.narrow[i * 4 + 3] = 0
      put(p.shade, i, [28, 18, 58], shade * a)
      put(p.wide, i, rgb, wide * a)
      put(p.narrow, i, tint, narrow * a)
    },
  }
  function draw(layerPlane, coverage, x0, y0, x1, y1, fn) {
    layer = layerPlane
    mask = coverage
    for (let y = max(0, y0); y < min(y1, N); y++)
      for (let x = max(0, x0); x < min(x1, N); x++) {
        i = y * N + x
        fn(x + 0.5, y + 0.5, paint)
      }
  }
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      i = y * N + x
      const pool = sat(1 - hypot(x - 1040, y - 801) / 1650)
      put(paper, i, mix([223, 191, 169], [255, 248, 225], pool), 1)
      put(night, i, mix([20, 18, 44], [74, 87, 121], pool), 1)
    }
  for (const s of lights) draw(silk, masks.cloth, 0, 0, N, N, (x, y, p) => ribbon(x, y, s, p))
  draw(metal, masks.pin, 632, 418, 1416, 1202, brooch)
  draw(glass, masks.pin, 883, 1160, 1165, 1712, pendant)
  for (const flower of petals) {
    const [x, y, r] = flower
    draw(bloom, masks.flowers, x - 2 * r, y - 2 * r, x + 2 * r, y + 2 * r, (x, y, p) =>
      blossom(x, y, flower, p)
    )
  }
  const { project, rim } = shadows(masks)
  const layers = [],
    groups = []
  function add(name, items, hidden = false) {
    groups.push({ name, count: Object.keys(items).length, hidden })
    for (const [name, bytes] of Object.entries(items))
      layers.push({ name, rgba: new Uint8Array(bytes.buffer) })
  }
  const lighting = { dark: '02 · 深底', right: '07 · 右光', left: '08 · 左光' }
  add('01 · 浅底', { 暖纸: paper })
  add(lighting.dark, { 夜蓝: night }, true)
  add('03 · 双缎', { '双缎 · 固有色': silk, 金线与蓝绣: thread })
  add('04 · 星扣', { 镂银与蓝晶: metal, 吊环与水滴: glass })
  add('05 · 落樱', { 花瓣与花蕊: bloom })
  add('06 · 接触', { 压边阴影: project(0) })
  for (const s of [1, -1]) {
    const { shade, wide, narrow, lattice } = passes[s]
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        i = y * N + x
        const k = windowLight(x, y, s)
        const surface = max(masks.pin[i], masks.cloth[i], masks.flowers[i]) / 255
        put(lattice, i, [39, 36, 79], k * (0.62 - 0.31 * surface))
        wide[4 * i + 3] *= 1 - k * 0.69
        narrow[4 * i + 3] *= 1 - k * 0.48
      }
    // Tiny diffracted crosses at the source-facing facets, inside the metal.
    for (const [cx, cy, reach] of [
      [1024 + s * 48, 759, 37],
      [1024 + s * 191, 641, 41],
      [1024 - s * 120, 1047, 21],
      [1024 + s * 65, 1524, 18],
    ]) {
      for (let dy = -reach; dy <= reach; dy++)
        for (let dx = -reach; dx <= reach; dx++) {
          const j = (cy + dy) * N + cx + dx
          if (!masks.pin[j]) continue
          const u = 0.972 * dx - 0.236 * dy,
            v = 0.972 * dy + 0.236 * dx
          const sparkle = sat(1 - hypot(u, v) / reach) ** 1.5
          const a = sparkle * (highlight(min(abs(u), abs(v)), 0.98) * 1.76 + 0.58 * highlight(hypot(u, v), 8))
          if (a > narrow[j * 4 + 3] / 255) put(narrow, j, [255, 255, 248], a)
        }
    }
    const sign = s < 0 ? '左 · ' : '右 · '
    add(
      s < 0 ? lighting.left : lighting.right,
      {
        [sign + '窗格']: lattice,
        [sign + '投影']: project(s),
        [sign + '暗面']: shade,
        [sign + '宽反光']: wide,
        [sign + '镜面']: narrow,
        [sign + '断续边光']: rim(s),
      },
      s > 0
    )
    const accents = glints(s)
    layers.push(...accents)
    groups.at(-1).count += accents.length
  }
  return { title: '星扣与双缎 · A2', width: N, height: N, lighting, layers, groups }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(await buildLive(process.argv[2] || 'a2', materialCard()))
