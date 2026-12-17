// Tiny geometric calibration, independent of all private assets.
import { buildLive } from './build-live.mjs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
export function variantCase() {
  const layers = [],
    groups = [],
    width = 128,
    height = 128
  const box = (left, top, right, bottom) => ({ left, top, right, bottom })
  const variants = {
    expressions: ['Rest', 'Smile', 'Surprise'],
    lights: ['Sun', 'Shade'],
    anchors: [
      { name: 'left', x: 36, y: 53 },
      { name: 'right', x: 91, y: 53 },
    ],
    regions: [box(28, 40, 50, 66), box(78, 40, 100, 66), box(48, 72, 80, 93)],
    frozen: [box(30, 102, 98, 121)],
    accessory: { layer: 'Stone', bounds: box(52, 10, 76, 30) },
  }
  let count = 0
  function paint(name, rects) {
    const rgba = Buffer.alloc(width * height * 4)
    for (const [x, y, w, h, c] of rects)
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) rgba.set(c, 4 * (j * width + i))
    layers.push({ name, rgba })
  }
  function group(name, hidden = false) {
    groups.push({ name, hidden, count: layers.length - count })
    count = layers.length
  }
  const line = [52, 42, 92, 255]
  paint('Ground', [
    [0, 0, 128, 128, [202, 237, 252, 255]],
    [16, 20, 96, 94, [252, 220, 196, 255]],
  ])
  paint('Stone', [[56, 12, 16, 16, [82, 44, 156, 255]]])
  group('Base')
  for (const i of [1, 2, 0]) {
    for (const [index, x] of [30, 80].entries()) {
      paint('Eye ' + index + '-' + i, [[x, 52 - i * 3, 17, 8 - i * 2, line]])
    }
    paint('Lip ' + i, [[50 + i * 4, 78 - i * 2, 28 - i * 8, 3 + i * 4, line]])
    group(variants.expressions[i], i !== 0)
  }
  for (const i of [1, 0]) {
    paint('Light ' + i, [[0, 0, width, height, i ? [30, 42, 132, 90] : [255, 244, 213, 50]]])
    group(variants.lights[i], i !== 0)
  }
  paint('Collar', [[31, 104, 66, 13, line]])
  group('Trim')
  return { title: 'Three by two', width, height, variants, layers, groups }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  console.log(await buildLive(process.argv[2], variantCase()))
