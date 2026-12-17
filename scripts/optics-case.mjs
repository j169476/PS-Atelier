// Neutral R2/R3 plate. No image assets. Keep the complete sampled colour
// field separate from the edge treatment and the directional lights.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLive } from './build-live.mjs'
import { pendantField, displacePlane, blurPlane, overPlane } from '../core/drawing/optics.mjs'
import { directionalRim, highlight as bell } from '../core/drawing/light.mjs'
import { guidePattern } from '../core/drawing/guide-pattern.mjs'
import { strandGuide } from '../core/drawing/guide.mjs'

const { abs, round, hypot, sin, cos, min, max, PI } = Math
const sat = (v) => max(0, min(1, v))
const put = (bytes, i, rgb, a = 1) => {
  if (a <= 0) return
  for (let c = 0; c < 3; c++) bytes[4 * i + c] = round(255 * sat(rgb[c] / 255))
  bytes[4 * i + 3] = round(255 * sat(a))
}
const dot = (x, y, size) => sat(0.5 + size - hypot(x, y))
const line = (d, w) => sat(0.5 + w - abs(d))
const wrap = (x, h) => x - round(x / h) * h

export function glass({ width, height, data, cx, cy, rx, ry, power }) {
  const field = pendantField({ cx, cy, rx, ry, power })
  const warp = displacePlane({ width, height, data, ...field })
  const tint = new Uint8Array(data.length),
    bezel = new Uint8Array(data.length)
  const lights = [new Uint8Array(data.length), new Uint8Array(data.length)]
  const { top, left, mask, rows, columns } = field
  const exposed = new Uint8Array(width * height)
  for (let y = 0, k = 0; y < rows; y++)
    for (let x = 0; x < columns; x++, k++) {
      if (!mask[k]) continue
      const i = (top + y) * width + left + x
      const v = (y + top + 0.5 - cy) / ry,
        u = (x + left + 0.5 - cx) / rx / (1 + 0.55 * v)
      const r = hypot(u, v),
        a = mask[k] / 255
      const facet = abs(u) * 0.92 + v * 0.46
      const seam = max(line((facet - 0.79) * rx, 1.2), line((v - 0.72 + 0.21 * abs(u)) * ry, 0.73))
      const env = sat((v + 0.9) * 0.55)
      const edge = bell(r - 0.945, 0.072)
      put(
        tint,
        i,
        [89 + 53 * env, 106 + 122 * env, 210 + 37 * env],
        a * (0.15 + 0.34 * edge + 0.17 * sat(v) + 0.2 * (facet > 0.79))
      )
      const band = line((r - 0.987) * rx, 1.54)
      const silver = sin(Math.atan2(v, u) * 7.2 + r * 37)
      if (band > 0.01) put(bezel, i, [197 + 51 * silver, 183 + 51 * silver, 189 + 58 * silver], a * band)
      else put(bezel, i, [243, 253, 255], a * max(seam * 0.65, 0.54 * bell(r - 0.92, 0.008)))
      for (const [j, s] of [-1, 1].entries()) {
        const n = s * u
        const beam = bell(n - 0.626, 0.057) * bell(v + 0.21, 0.32)
        const glint = dot((n - 0.45) * rx, (v + 0.37) * ry, rx * 0.043)
        const rim = bell(r - 0.944, 0.024) * sat(n - 0.68 * v)
        const shard = bell(facet - 0.8, 0.03) * sat(0.2 - n)
        const caustic = bell(v - 0.78 + 0.27 * abs(n), 0.057) * sat(0.45 - n)
        const frost = bell(n + 0.792, 0.069) * bell(v - 0.25, 0.34)
        put(
          lights[j],
          i,
          frost > 0.1 || caustic > 0.28 ? [201, 247, 255] : [255, 246, 218],
          a * (1.45 * beam + glint + rim + 0.8 * shard + caustic + frost)
        )
      }
      exposed[i] = mask[k]
    }
  return { field, warp, tint, bezel, lights, exposed }
}

export function petals(width, height, items, radius) {
  const data = new Uint8Array(width * height * 4)
  for (const [cx, cy, r, angle] of items) {
    const dx = cos(angle),
      dy = sin(angle)
    for (let y = max(0, Math.floor(cy - 1.2 * r)); y < min(height, cy + 1.2 * r); y++)
      for (let x = max(0, Math.floor(cx - 1.2 * r)); x < min(width, cx + 1.2 * r); x++) {
        const u = ((x - cx) * dx + (y - cy) * dy) / r
        const v = ((y - cy) * dx - (x - cx) * dy) / r + 0.19 * sin(u * 2 + 0.65)
        const d = 1 - u * u - v * v * (5.2 - 1.9 * u) - 0.21 * bell(v, 0.063) * sat(u * 5)
        const a = sat(d * r * 0.24 + 0.5)
        const fold = sat(
          0.41 + 0.43 * u - 0.24 * sin(v * 6) + 0.18 * bell(v + 0.24, 0.15) + 0.17 * bell(d, 0.065)
        )
        if (a > 0) put(data, y * width + x, [182 + 108 * fold, 63 + 174 * fold, 140 + 101 * fold], a)
      }
  }
  return blurPlane({ width, height, data, radius })
}

export function silk(width, height, part, widths, repeat = 8) {
  const guide = strandGuide(part, widths)
  const data = new Uint8Array(256 * 256 * 4)
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const t = (y - 127.5) / 128,
        p = (x / 256) * 2 * PI
      const f = t + 0.12 * cos(p) * sin(t * PI)
      const l = 0.25 + 0.55 * bell(f + 0.23, 0.36) + 0.22 * bell(f - 0.63, 0.19) + 0.14 * cos(p + 8 * f)
      const u = wrap(x - 128, 128),
        v = wrap(y - 128 + 12 * sin(p), 102)
      const rho = hypot(u, v),
        theta = Math.atan2(v, u)
      const flower = line(rho - 22 - 11 * cos(theta * 5), 2.2) + dot(u, v, 4)
      const pattern = max(
        flower,
        line(abs(u) + abs(v) - 50, 1.35),
        line(abs(t) * 128 - 115, 1.9),
        line(abs(t) * 128 - 122, 1.27)
      )
      const k = sat(l + 0.64 * pattern)
      put(data, y * 256 + x, [144 + 111 * k, 138 + 116 * k, 189 + 66 * k])
    }
  return guidePattern({ width, height, texture: { width: 256, height: 256, data }, guide, repeat })
}

export function opticsCase() {
  const width = 1080,
    height = 810
  const plane = () => new Uint8Array(width * height * 4)
  const knot = (x, y, a = x, b = y, c = x, d = y) => ({
    kind: 'corner',
    anchor: [x, y],
    incoming: [a, b],
    outgoing: [c, d],
  })
  const ribbon = silk(
    width,
    height,
    {
      closed: false,
      points: [
        knot(-30, 247, -30, 247, 240, 96),
        knot(506, 450, 278, 424, 734, 476),
        knot(1190, 437, 855, 277),
      ],
    },
    [
      [0, 145],
      [0.4, 329],
      [0.77, 207],
      [1, 285],
    ]
  )
  const strand = { closed: false, points: [knot(8, 191, 8, 191, 421, 160), knot(1027, 670, 618, 716)] }
  const glints = plane()
  for (let k = 0; k < 8; k++) {
    const g = strandGuide(strand, [
      [0, 51],
      [0.44, 81],
      [0.87, 46],
      [1, 0],
    ])
    const track = guidePattern({
      width,
      height,
      guide: g,
      repeat: 1,
      edges: [-0.94 + k * 0.237, -0.78 + k * 0.237],
      texture: {
        width: 1,
        height: 1,
        data: Uint8Array.of(...(k % 4 === 0 ? [117, 100, 152, 164] : [254, 249, 255, 242])),
      },
    })
    for (let i = 0; i < track.length; i += 4) if (track[i + 3]) glints.set(track.subarray(i, i + 4), i)
  }
  const layers = [],
    groups = []
  const lighting = { dark: '02 · 深灰', left: '07 · 左光', right: '06 · 右光' }
  const add = (name, items, hidden = false) => {
    groups.push({ name, count: Object.keys(items).length, hidden })
    for (const [name, rgba] of Object.entries(items)) layers.push({ name, rgba })
  }
  add('01 · 浅灰', {
    浅灰检查底: plane()
      .fill(232)
      .map((v, i) => (i % 4 === 3 ? 255 : v)),
  })
  add(
    lighting.dark,
    {
      深灰检查底: plane()
        .fill(36)
        .map((v, i) => (i % 4 === 3 ? 255 : v)),
    },
    true
  )
  add('03 · 远花', {
    后景虚化: petals(
      width,
      height,
      [
        [138, 596, 86, 2.6],
        [835, 240, 92, -0.77],
        [924, 130, 39, -0.5],
        [405, 138, 54, -2],
      ],
      7
    ),
  })
  add('04 · 织物', { 白花缎: ribbon, 银丝: glints })
  const fieldData = overPlane({ width, height, back: ribbon, front: glints })
  const { warp, tint, bezel, lights, exposed } = glass({
    width,
    height,
    data: fieldData,
    cx: 517,
    cy: 411,
    rx: 114,
    ry: 181,
  })
  const chain = plane()
  for (let y = 0; y < 251; y++)
    for (let x = 485; x < 550; x++) {
      const d = hypot(x - 517, y - 226)
      const a = y < 210 ? max(line(x - 517, 1.2), dot(x - 517, wrap(y, 15), 4)) : line(d - 15, 3)
      put(chain, y * width + x, [187 + 64 * sin(x), 155 + 44 * sin(x), 143 + 28 * sin(x)], a)
    }
  add('05 · 水滴', { 位移: warp, 透色: tint, 切面: bezel, 挂环: chain })
  const mask = new Uint8Array(width * height)
  for (let i = 0; i < mask.length; i++) mask[i] = ribbon[4 * i + 3]
  for (const [j, s] of [-1, 1].entries()) {
    const rim = directionalRim({ width, height, mask, occluder: exposed, light: [s, -0.56], reach: 6 })
    for (let p = 0; p < rim.length; p++)
      if (rim[p]) {
        const d = (p % width) / width
        put(lights[j], p, [255, 228, 167], (rim[p] / 255) * sat(0.53 + 0.54 * sin(d * 20)))
      }
  }
  add(lighting.right, { 右侧反光: lights[1] }, true)
  add(lighting.left, { 左侧反光: lights[0] })
  add('08 · 近花', {
    近景虚化: petals(
      width,
      height,
      [
        [267, 316, 114, 0.87],
        [838, 636, 152, 2.18],
        [981, 552, 55, 2],
      ],
      14
    ),
  })
  return { title: '薄光 · 透色与景深', width, height, layers, groups, lighting }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(await buildLive(process.argv[2] || 'optics', opticsCase()))
