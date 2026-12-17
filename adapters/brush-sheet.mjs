import { PNG } from 'pngjs'
import { z } from 'zod'
import { demand, compose, pen } from '../core/studio.mjs'

export const controls = z.strictObject({
  size: z.int().min(1).max(48).optional(),
  opacity: z.int().min(1).max(100).optional(),
  flow: z.int().min(1).max(100).optional(),
  angle: z.int().min(-180).max(180).optional(),
  hardness: z.int().min(0).max(100).optional(),
})
const W = 256,
  H = 96
function image(src) {
  const bytes = Buffer.from(src, 'base64')
  demand(
    bytes.length <= 8 * 1024 * 1024 && bytes.length > 32 && bytes.toString('ascii', 12, 16) === 'IHDR',
    'INVALID_BITMAP'
  )
  const w = bytes.readUInt32BE(16),
    h = bytes.readUInt32BE(20)
  demand(
    w * h > 0 && w <= 4096 && h <= 4096 && w * h <= 5000000 && bytes[24] === 8 && !bytes[28],
    'INVALID_BITMAP'
  )
  return PNG.sync.read(bytes)
}
// Box-average the sampled shape. Keep fixed paper grain in document space.
function grid(src, paper, invert) {
  const { width: w, height: h, data: p } = image(src)
  const n = 64,
    stepX = paper ? Math.max(1, Math.floor(w / 256)) : w / n,
    stepY = paper ? Math.max(1, Math.floor(h / 256)) : h / n
  const sample = (x, y) => {
    let total = 0,
      count = 0
    for (let v = Math.floor(stepY * y); v < Math.ceil(stepY * (y + 1)); v++)
      for (let u = Math.floor(stepX * x); u < Math.ceil(stepX * (x + 1)); u++) {
        const i = 4 * (Math.min(v, h - 1) * w + Math.min(w - 1, u))
        total += ((invert ? 255 - p[i] : p[i]) * p[i + 3]) / 255
        count++
      }
    return Math.round(total / count)
  }
  return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => sample(x, y)))
}
export function kind(row) {
  if (row.shape) return 'sampled'
  if (/-Hard\.|-Medium\.|-Soft\./i.test(row.bundled)) return 'round'
  return 'fallback'
}
export function approximate(row, overrides = {}, pressure = true, id = 'trial', color = [53, 48, 79]) {
  const opts = controls.parse(overrides),
    type = kind(row)
  demand(opts.hardness === undefined || type === 'round', 'UNSUPPORTED_HARDNESS')
  demand(!row.shape || row.shapeData, 'MISSING_SHAPE')
  demand(!row.grain || row.grainData, 'MISSING_GRAIN')
  const soft = /soft/i.test(row.bundled)
  const size = opts.size ?? 28
  const hardness = opts.hardness ?? (soft ? 0 : /medium/i.test(row.bundled) ? 50 : 100)
  const flow =
    opts.flow ??
    Math.max(
      1,
      Math.round(
        100 *
          (row.dynamicsGlazeFlow ?? 1) *
          (soft ? (row.plotSpacing > 0.06 ? 0.7 : 0.13) : type === 'sampled' ? 0.29 : 0.62)
      )
    )
  const opacity = opts.opacity ?? Math.max(1, Math.round(100 * (row.paintOpacity ?? 1)))
  const speed = row.dynamicsPressureSize ?? 0,
    fade = row.dynamicsPressureOpacity ?? 0
  const profile = pressure
    ? [
        [0, 0.015],
        [0.15, 0.34],
        [0.3, 0.76],
        [0.51, 1],
        [0.7, 0.82],
        [0.86, 0.37],
        [1, 0.02],
      ]
    : [
        [0, 1],
        [1, 1],
      ]
  const make = (a, amount) => profile.map(([t, p]) => [t, a * (1 - amount * (1 - p))])
  const values = { size, hardness, angle: opts.angle ?? 0, opacity, flow }
  const brush = pen.parse({
    widths: pressure
      ? make(size, speed).map(([t, v]) => {
          const length = t < 0.5 ? row.pencilTaperStartLength : row.pencilTaperEndLength
          const taper = length ? Math.max(0, 1 - Math.min(t, 1 - t) / Math.max(0.01, length * 0.42)) : 0
          return [t, v * (1 - taper * (row.pencilTaperSize ?? 0))]
        })
      : make(size, 0),
    ink: {
      renderer: 'ink-v1',
      id,
      seed: 179,
      aspect: 1,
      spacing: Math.max(0.65, Math.min(8, (row.plotSpacing || 0.04) * size)),
      colors: [
        [0, ...color],
        [1, ...color],
      ],
      flow: make(flow / 100, fade),
      grain: row.paper && row.paper !== '$null' && !row.grain && !/Blank/.test(row.paper) ? 0.45 : 0,
      opacity: opacity / 100,
      hardness: hardness / 100,
    },
    tip: {
      angle: values.angle,
      scatter: row.shapeScatter ?? 0,
      ...(row.shape ? { texture: grid(row.shapeData, false, row.shapeInverted) } : {}),
      ...(row.grain ? { paper: grid(row.grainData, true, row.textureInverted) } : {}),
    },
  })
  return { brush, values }
}
export const testCurve = [
  [
    [28, 67],
    [28, 67],
    [85, 0],
  ],
  [
    [166, 96],
    [228, 30],
    [228, 30],
  ],
]
export function sample(brush) {
  const { data, box } = compose({ width: W, height: H }, [{ type: 'ink', knots: testCurve, ...brush }])
  const rgb = Buffer.alloc(W * H * 3, 255)
  for (let y = box.top, k = 0; y < box.bottom; y++)
    for (let x = box.left; x < box.right; x++, k += 4) {
      for (let c = 0; c < 3; c++)
        rgb[3 * (y * W + x) + c] = 255 - Math.round(((255 - data[k + c]) * data[k + 3]) / 255)
    }
  return rgb
}
export function author(row) {
  demand(row.thumbData, 'NO_THUMBNAIL')
  const im = image(row.thumbData)
  const rgb = Buffer.alloc(W * H * 3, 34)
  const scale = Math.min(W / im.width, H / im.height)
  const w = Math.max(1, Math.floor(im.width * scale)),
    h = Math.max(1, Math.floor(im.height * scale))
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = Math.floor((y * im.height) / h),
        u = Math.floor((x * im.width) / w)
      const k = 4 * (v * im.width + u)
      const b = 3 * ((y + Math.floor((H - h) / 2)) * W + x + Math.floor((W - w) / 2))
      for (let c = 0; c < 3; c++) rgb[b + c] = Math.round(34 + ((im.data[k + c] - 34) * im.data[k + 3]) / 255)
    }
  return rgb
}
export function classify(rgb) {
  let light = 0,
    ink = 0,
    holes = 0,
    rough = 0,
    previous = 0,
    peak = 0,
    edge = 0
  for (let x = 0; x < W; x++) {
    let last = -1,
      count = 0
    for (let y = 0; y < H; y++) {
      const i = 3 * (W * y + x),
        v = 255 - Math.min(rgb[i], rgb[i + 1], rgb[i + 2])
      if (v < 9) continue
      if (v < 120) light++
      if (last >= 0 && last < y - 1) holes++
      if (last === y - 1 && Math.abs(v - previous) > 53) rough++
      previous = v
      last = y
      ink++
      count++
    }
    peak = Math.max(count, peak)
    if (x === 37 || x === 218) edge += count
  }
  if (!ink) return 'empty'
  if (holes > 80 || rough > ink * 0.16) return 'texture'
  if (light / ink > 0.35) return 'glaze'
  if (edge < peak * 0.92) return 'line'
  return peak >= 20 ? 'fill' : 'line'
}
const digits = [
  '111101101101111',
  '010110010010111',
  '111001111100111',
  '111001111001111',
  '101101111001001',
  '111100111001111',
  '111100111101111',
  '111001001001001',
  '111101111101111',
  '111101111001111',
]
export function sheet(cells) {
  demand(cells.length > 0 && cells.length <= 8)
  const cols = Math.min(cells.length, 2),
    width = cols * 300,
    height = Math.ceil(cells.length / cols) * 104
  const data = Buffer.alloc(width * height * 4, 255)
  function dot(x, y, r, g, b) {
    const i = 4 * (y * width + x)
    data[i] = r
    data[i + 1] = g
    data[i + 2] = b
  }
  cells.forEach((rgb, i) => {
    demand(rgb.length === W * H * 3)
    const u = (i % cols) * 300,
      v = Math.floor(i / cols) * 104
    for (let y = 0; y < 104; y++)
      for (let x = 0; x < 300; x++) {
        if (x >= 40 && x < 296 && y >= 4 && y < 100) {
          const j = ((y - 4) * W + x - 40) * 3
          dot(u + x, v + y, rgb[j], rgb[j + 1], rgb[j + 2])
        } else if (x >= 4 && x < 40 && y >= 4 && y < 100) dot(u + x, v + y, 57, 66, 96)
        else dot(u + x, v + y, 215, 220, 233)
      }
    for (const [k, b] of [...digits[i + 1]].entries())
      if (b === '1')
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++)
            dot(u + 16 + (k % 3) * 4 + x, v + 42 + Math.floor(k / 3) * 4 + y, 245, 251, 255)
  })
  return PNG.sync.write({ data, width, height })
}
