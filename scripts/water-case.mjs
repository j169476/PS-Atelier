// Reproducible Live exercise without external art.
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'
import { runtime } from '../adapters/identity.mjs'
import { buildLive } from './build-live.mjs'
import { waterKernel } from '../core/drawing/water.mjs'
import { auditWater } from './audit-water.mjs'
import { waterHTML } from './water-view.mjs'
import { writeWaterSequence } from './water-sequence.mjs'

export const setting = {
  line: 240,
  sunX: 185,
  reflection: '倒影',
  crests: '波光',
  first: { x: 164, y: 75 },
  second: { x: 476, y: 112 },
}
export function waterCase(east = false) {
  const { line, sunX, reflection, crests, first, second } = setting
  const width = 640,
    height = 400,
    rows = height - line
  const floor = new Uint8Array(width * height * 4)
  const front = new Uint8Array(floor.length)
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += 4) {
      const v = y / line,
        d = Math.hypot(x - sunX, y - 110)
      const haze = Math.exp((-d * d) / 13000)
      const peak = 165 + 27 * Math.sin(x * 0.021) + 13 * Math.cos(x * 0.039) + 4 * Math.cos(x * 0.089)
      const sky =
        d < 46
          ? [255, 245, 204]
          : [28 + 159 * v + 90 * haze, 49 + 55 * v + 75 * haze, 94 + 61 * v + 34 * haze]
      const rgb = y >= line ? [13, 38, 70] : y > peak ? [56, 53, 94] : sky
      for (let c = 0; c < 3; c++) floor[p + c] = Math.min(255, Math.round(rgb[c]))
      floor[p + 3] = 255
      const r = Math.hypot((x - 497) / 2.8, y - 351)
      if (r < 30) front.set([60, 140, 141, r < 28 ? 255 : 132], p)
    }
  const water = waterKernel().prepare({
    width,
    height: line,
    rows,
    sunX,
    source: floor.subarray(0, width * line * 4),
  })(east ? second : first)
  const names = ['暮色', reflection, crests, '浮叶']
  const groups = names.map((name, i) => ({ name, count: 1, compare: i > 0 }))
  const layers = [floor, water.reflection, water.crests, front].map((data, i) => {
    const rgba = new Uint8Array(floor.length)
    rgba.set(data, rgba.length - data.length)
    return { name: names[i], rgba }
  })
  return { width, height, title: east ? '潮生 · 东' : '潮生 · 西', layers, groups }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, label, id, other, otherId] = process.argv.slice(2)
  if (mode === 'west' || mode === 'east') console.log(await buildLive(label, waterCase(mode === 'east')))
  else if (mode === 'review') {
    const { a, b, report } = await auditWater(label, id, other, otherId, setting)
    const dir = join(runtime, 'water-' + id + '-' + otherId)
    await mkdir(dir)
    await writeFile(join(dir, 'proof.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
    await writeFile(join(dir, 'review.html'), await waterHTML(a, b, setting), { flag: 'wx' })
    await writeWaterSequence(join(dir, 'plates'), a, b, setting, { frames: 144 })
    console.log(dir, report)
  } else throw Error('Expected west|east label, or review labelA idA labelB idB')
}
