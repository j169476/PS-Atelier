// Package trusted local artwork for an offline UXP session. Only fixed JSON
// and cropped RGBA planes enter the bundle. No filesystem paths in the study.
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lightViews } from '../core/drawing/light.mjs'
import { canvasFits, stagePlan } from '../core/drawing/canvas.mjs'
import { z } from 'zod'
import { variantViews, checkRig } from '../core/drawing/variants.mjs'
import { sceneViews } from '../core/drawing/scene.mjs'
import { checkScene } from '../core/drawing/scene-check.mjs'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { inkEngine, tiledInk } from '../core/drawing/ink.mjs'
import { createHash } from 'node:crypto'
import { pathGeometry } from '../core/drawing/path.mjs'

const text = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\x00-\x1f]+$/)
const size = z.number().int().min(64).max(4096)
const rgb = z.tuple([0, 1, 2].map(() => z.number().int().min(0).max(255)))
const widths = z
  .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(48)]))
  .min(2)
  .max(24)
const pixel = z.number().int().min(0).max(4096)
const box = z.strictObject({ left: pixel, top: pixel, right: pixel, bottom: pixel })
const origin = z.strictObject({ x: pixel, y: pixel })
const input = z.strictObject({
  stages: z.array(z.number().int()).max(6).optional(),
  scene: z
    .strictObject({
      edits: z
        .array(
          z.strictObject({
            kind: z.enum(['light', 'focus', 'ripple', 'cluster']),
            base: text.nullable(),
            alt: text,
            region: box,
            labels: z.tuple([text, text]),
          })
        )
        .min(1)
        .max(3),
      water: z.strictObject({ line: pixel, sunX: pixel, sources: z.tuple([origin, origin]) }).optional(),
      blur: z.number().int().min(1).max(64).optional(),
    })
    .optional(),
  variants: z
    .strictObject({
      expressions: z.tuple([text, text, text]),
      lights: z.tuple([text, text]),
      anchors: z
        .array(z.strictObject({ name: text, x: pixel, y: pixel }))
        .min(1)
        .max(64),
      regions: z.array(box).min(1).max(8),
      frozen: z.array(box).min(1).max(16),
      accessory: z.strictObject({ layer: text, bounds: box }),
    })
    .optional(),
  title: text,
  width: size,
  height: size,
  lighting: z.strictObject({ left: text, right: text, dark: text }).optional(),
  groups: z
    .array(
      z.strictObject({
        name: text,
        count: z.number().int().min(1).max(64),
        compare: z.boolean().default(false),
        hidden: z.boolean().default(false),
      })
    )
    .min(1)
    .max(16)
    .optional(),
  layers: z
    .array(
      z.union([
        z.strictObject({ name: text, rgba: z.instanceof(Uint8Array) }),
        // Trusted local artwork can rasterize on demand. No callback enters UXP.
        z.strictObject({ name: text, raster: z.custom((v) => typeof v === 'function') }),
        z.strictObject({ name: text, part: z.unknown(), rgb, widths }),
        z.strictObject({ name: text, part: z.unknown(), ink: z.unknown(), widths }),
      ])
    )
    .min(1)
    .max(64),
})
const check = (v) => {
  if (!v) throw Error('Invalid study')
}
export function compileStudy(spec) {
  const { title, width, height, layers, groups, lighting, variants, scene, stages } = input.parse(spec)
  check(canvasFits(width, height))
  const large = width > 2048 || height > 2048
  if (large) check(variants && !layers.some((l) => l.ink))
  if (stages) {
    check(variants)
    stagePlan(stages, layers.length)
  }
  check([variants, scene, lighting].filter(Boolean).length <= 1)
  check(groups || layers.length <= 40)
  if (groups) {
    check(groups.reduce((n, g) => n + g.count, 0) === layers.length)
    check(new Set(groups.map((g) => g.name)).size === groups.length)
    check(groups.filter((g) => g.compare).length <= 8)
    check(groups.some((g) => !g.hidden) && groups.every((g) => !(g.hidden && g.compare)))
  }
  if (lighting) lightViews(lighting, groups)
  const planes = new Map(),
    geometry = pathGeometry(),
    names = new Set(),
    ids = new Set()
  let bytes = 0
  const items = layers.map((layer, i) => {
    const { name } = layer
    const rgba = layer.raster ? layer.raster() : layer.rgba
    if (layer.raster) check(rgba instanceof Uint8Array)
    check(!names.has(name))
    names.add(name)
    let left = width,
      top = height,
      right = 0,
      bottom = 0
    if (rgba) {
      check(rgba.length === width * height * 4)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          if (rgba[4 * (y * width + x) + 3]) {
            left = Math.min(left, x)
            top = Math.min(top, y)
            right = Math.max(right, x + 1)
            bottom = Math.max(bottom, y + 1)
          }
      check(right > left && bottom > top)
      const stride = (right - left) * 4,
        size = stride * (bottom - top)
      check((bytes += size) <= (large ? 512 : lighting || variants || scene ? 320 : 128) * 1024 * 1024)
      const plane = Buffer.alloc(size)
      for (let y = top; y < bottom; y++)
        plane.set(rgba.subarray(4 * (y * width + left), 4 * (y * width + right)), stride * (y - top))
      planes.set(i, plane)
      return { name, bounds: { left, top, right, bottom }, size }
    }
    const { rgb, widths } = layer
    check(
      widths[0][0] === 0 &&
        widths.at(-1)[0] === 1 &&
        widths.every(([t], i) => i === 0 || t > widths[i - 1][0])
    )
    const max = Math.max(...widths.map((p) => p[1]))
    check(max >= 1)
    const part = geometry.transform([layer.part]).parts[0]
    check(!part.closed)
    for (const p of part.points)
      for (const q of [p.incoming, p.anchor, p.outgoing]) {
        check(q[0] >= 0 && q[0] <= width && q[1] >= 0 && q[1] <= height)
        for (let c = 0; c < 2; c++) q[c] = Math.round(q[c] * 16) / 16
      }
    // PS 25.9 reports a smooth point for open cubic handles, even at a bend.
    // Preserve the coordinates of both independent handles.
    for (const [i, p] of part.points.entries()) {
      const [x, y] = p.anchor
      const u = p.incoming[0] - x,
        v = p.incoming[1] - y,
        w = p.outgoing[0] - x,
        h = p.outgoing[1] - y
      if (i === 0) check(!u && !v)
      if (i === part.points.length - 1) check(!w && !h)
      p.kind = u || v || w || h ? 'smooth' : 'corner'
    }
    const line = geometry.flatten([part], 1 / 16)[0]
    const pad = max / 2 + 1
    let length = 0
    for (const [k, [x, y]] of line.entries()) {
      if (k) length += Math.hypot(x - line[k - 1][0], y - line[k - 1][1])
      left = Math.min(left, Math.max(0, Math.floor(x - pad)))
      right = Math.max(right, Math.min(width, Math.ceil(x + pad)))
      top = Math.min(top, Math.max(0, Math.floor(y - pad)))
      bottom = Math.max(bottom, Math.min(height, Math.ceil(y + pad)))
    }
    check(length >= 1 && length <= 4096 && (right - left) * (bottom - top) <= 1048576)
    const bounds = { left, top, right, bottom }
    if ('ink' in layer) {
      const ink = structuredClone(layer.ink)
      const engine = inkEngine(line, widths, ink, bounds)
      check(!ids.has(ink.id))
      ids.add(ink.id)
      const pixels = tiledInk(engine, 128)
      check(pixels.some((v, j) => j % 4 === 3 && v > 0))
      const digest = createHash('sha256').update(pixels).digest('hex')
      return { name, part, widths, ink, bounds, input: structuredClone(layer.part), digest }
    }
    return { name, part, rgb, widths, bounds }
  })
  if (variants) checkRig({ width, height, groups, layers: items, variants })
  if (scene) checkScene({ width, height, groups, layers: items, scene })
  return {
    study: {
      ...(stages ? { stages } : {}),
      ...(variants ? { variants } : {}),
      ...(scene ? { scene } : {}),
      title,
      width,
      height,
      layers: items,
      ...(lighting ? { lighting } : {}),
      ...(groups ? { groups } : {}),
    },
    planes,
  }
}
export async function buildLive(label, spec) {
  check(/^[a-z0-9-]{1,48}$/.test(label))
  const { study, planes } = compileStudy(spec)
  const dest = join(runtime, 'live-' + label)
  const source = (path) => readFile(new URL('../apps/' + path, import.meta.url), 'utf8')
  const js = [
    'const study=' + JSON.stringify(study) + ';',
    hostSource,
    'const geometry=(' + pathGeometry.toString() + ')();',
    ...(study.layers.some((l) => l.ink) ? [inkEngine.toString()] : []),
    ...(study.lighting ? [lightViews.toString()] : []),
    ...(study.variants ? [variantViews.toString()] : []),
    ...(study.scene ? [sceneViews.toString()] : []),
    await source('uxp/live.js'),
    await source('uxp/paths.js'),
    ...(study.groups ? [await source('live/groups.js')] : []),
    await source('live/player.js'),
  ].join('\n')
  check(Buffer.byteLength(js) <= 1024 * 1024)
  new Function(js)
  await mkdir(dest)
  const save = (name, bytes) => writeFile(join(dest, name), bytes, { flag: 'wx' })
  for (const [i, data] of planes) await save(i + '.rgba', data)
  await save('main.js', js)
  await save('index.html', await source('live/index.html'))
  await save(
    'manifest.json',
    JSON.stringify(
      {
        manifestVersion: 5,
        id: 'local.psatelier.live',
        name: 'PS Atelier Live',
        version: '0.33.0',
        main: 'index.html',
        host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
        entrypoints: [
          {
            type: 'panel',
            id: 'live',
            label: { default: 'PS Atelier · Live' },
            minimumSize: { width: 240, height: study.groups ? 370 : 320 },
            preferredFloatingSize: { width: 260, height: study.groups ? 380 : 330 },
          },
        ],
      },
      null,
      2
    )
  )
  return dest
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const point = (x, y) => ({ kind: 'corner', anchor: [x, y], incoming: [x, y], outgoing: [x, y] })
  const layers = [
    [18, 47, 80],
    [32, 167, 166],
    [236, 162, 78],
  ].map((rgb, i) => {
    const y = 320 + i * 105
    return {
      name: 'Wave 0' + (i + 1),
      rgb,
      widths: [
        [0, 0],
        [0.4, 40],
        [0.8, 12],
        [1, 0],
      ],
      part: {
        closed: false,
        points: [
          { ...point(86, y), outgoing: [400, y - 300 + 90 * i] },
          { ...point(942, y - 80), incoming: [600, y + 270 - 90 * i] },
        ],
      },
    }
  })
  const spec = { title: '三道潮汐', width: 1024, height: 768, layers }
  if (process.argv[3] === '--groups')
    spec.groups = [
      { name: '海浪', count: 2, compare: true },
      { name: '晨光', count: 1, compare: true },
    ]
  console.log(await buildLive(process.argv[2] || 'waves', spec))
}
