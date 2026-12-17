// Small synthetic host fixtures. All inputs are built here from geometry.
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { leafSpray } from '../core/drawing/landscape.mjs'
import { blurPlane } from '../core/drawing/optics.mjs'
import { waterKernel } from '../core/drawing/water.mjs'
import { buildLive } from './build-live.mjs'

export function sceneCase(mode = 'woods') {
  if (!['woods', 'water'].includes(mode)) throw Error('Expected woods or water')
  const width = 192,
    height = 128,
    line = 76
  const layers = [],
    groups = [],
    scene = { edits: [], blur: 2 }
  const box = (left, top, right, bottom) => ({ left, top, right, bottom })
  const plane = () => Buffer.alloc(width * height * 4)
  function fill(out, x, y, w, h, color) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out.set(color, 4 * (j * width + i))
  }
  function group(name, hidden, ...planes) {
    groups.push({ name, hidden, count: planes.length })
    for (const [k, rgba] of planes.entries()) layers.push({ name: name + ' ' + k, rgba })
  }
  const sky = plane()
  for (let i = 0; i < height; i++)
    fill(sky, 0, i, width, 1, i < line ? [64 + 2 * i, 100 + i, 210, 255] : [23, 58, 102, 255])
  fill(sky, 19, 28, 8, 48, [229, 140, 31, 255])
  fill(sky, 105, 8, 45, 57, [255, 240, 193, 255])
  group('Source', false, sky)
  if (mode === 'woods') {
    const leaves = plane()
    for (const { x, y, light } of leafSpray({
      work: 'Test',
      key: 'A',
      center: [42, 35],
      radii: [21, 20],
      count: 38,
      size: 5,
    })) {
      fill(leaves, Math.floor(x), Math.floor(y), 4, 2, [33, 90 + Math.round(98 * light), 30, 234])
    }
    group('Sprig', true, leaves)
    for (const alt of [true, false]) {
      const streak = plane()
      fill(streak, alt ? 90 : 72, 16, 60, 88, [251, 183, 71, 85])
      group(alt ? 'East' : 'West', alt, streak)
    }
    scene.edits.push(
      { kind: 'light', base: 'West', alt: 'East', labels: ['W', 'E'], region: box(72, 16, 150, 104) },
      { kind: 'cluster', base: null, alt: 'Sprig', labels: ['Bare', 'Leaves'], region: box(14, 10, 71, 60) }
    )
  } else {
    const sunX = 126,
      sources = [
        { x: 33, y: 15 },
        { x: 142, y: 31 },
      ]
    scene.water = { line, sunX, sources }
    const render = waterKernel().prepare({
      width,
      height: line,
      rows: height - line,
      sunX,
      source: sky.subarray(0, 4 * line * width),
    })
    function water(data) {
      const result = plane()
      result.set(data, 4 * line * width)
      return result
    }
    for (const i of [1, 0]) {
      const { reflection, crests } = render(sources[i])
      group(i ? 'B' : 'A', !!i, water(reflection), water(crests))
    }
    scene.edits.push({
      kind: 'ripple',
      base: 'A',
      alt: 'B',
      labels: ['A', 'B'],
      region: box(0, line, width, height),
    })
  }
  const post = plane()
  fill(post, 112, 40, 5, 88, [77, 29, 33, 255])
  group('Post', false, post)
  const near = plane()
  fill(near, 107, 88, 48, 29, [21, 127, 122, 240])
  group('Crisp', true, near)
  group('Soft', false, blurPlane({ width, height, data: near, radius: scene.blur }))
  scene.edits.push({
    kind: 'focus',
    base: 'Soft',
    alt: 'Crisp',
    labels: ['Soft', 'Sharp'],
    region: box(95, 76, 170, 128),
  })
  return { width, height, title: 'Scene ' + mode, groups, layers, scene }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  console.log(await buildLive(process.argv[3], sceneCase(process.argv[2])))
