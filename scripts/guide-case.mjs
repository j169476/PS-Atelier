// Small neutral Live fixture, independent of any private artwork.
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { runtime } from '../adapters/identity.mjs'
import { strandGuide, strokeSeed } from '../core/drawing/guide.mjs'
import { guidePattern } from '../core/drawing/guide-pattern.mjs'
import { buildLive } from './build-live.mjs'
import { auditGuide } from './audit-guide.mjs'
import { buildGuideLoop, guideHTML } from './guide-loop.mjs'

const N = 512
const group = 'Ribbon'
const plane = () => new Uint8Array(N * N * 4)
const knot = (anchor, incoming = anchor, outgoing = anchor) => ({
  kind: 'corner',
  anchor,
  incoming,
  outgoing,
})
const motif = { width: 64, height: 32, data: new Uint8Array(64 * 32 * 4) }
for (let y = 0; y < 32; y++)
  for (let x = 0; x < 64; x++) {
    const v = Math.abs(y - 15.5),
      u = Math.abs(x - 31.5)
    const rim = v > 11 && v < 14
    const brocade = Math.abs(u * 0.38 + v - 9) < 1.6
    motif.data.set(
      rim || brocade ? [227, 195, 145, 255] : [62 + 2 * v, 47 + v, 106 + 3 * v, 255],
      4 * (y * 64 + x)
    )
  }
function disk(data, [x, y], r, base) {
  for (let j = Math.max(0, Math.floor(y - r - 1)); j < Math.min(N, y + r + 1); j++)
    for (let i = Math.max(0, Math.floor(x - r - 1)); i < Math.min(N, x + r + 1); i++) {
      const u = i + 0.5 - x,
        v = j + 0.5 - y
      const a = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(u, v)))
      if (!a) continue
      const k = Math.min(1, Math.hypot(u + r * 0.32, v + r * 0.32) / (r * 1.39))
      data.set([...base.map((c) => Math.round(255 + (c - 255) * k)), Math.round(255 * a)], (j * N + i) * 4)
    }
}
export function ribbonPose(phase) {
  const theta = phase * 2 * Math.PI,
    w = (1 - Math.cos(theta)) / 2
  const lag = phase === 0.5 ? 0 : Math.sin(theta)
  const part = {
    closed: false,
    points: [
      knot([65, 95], undefined, [230, 84]),
      knot([386 + 78 * w + 7 * lag, 436 - 214 * w + 15 * lag], [253 + 84 * w, 448 - 293 * w + 24 * lag]),
    ],
  }
  const guide = strandGuide(part, [
    [0, 10],
    [0.18, 72],
    [0.53, 44],
    [0.76, 54],
    [1, 0],
  ])
  const rgba = guidePattern({ width: N, height: N, guide, texture: motif, repeat: 10 })
  const keys = { work: 'sample', object: 'ribbon', version: 'v1' }
  const beads = plane()
  const positions = guide.stations(9, 0.1, 0.9)
  for (const { x, y, t } of positions) {
    const key = { ...keys, stroke: 'inlay-' + Math.round(100 * t) }
    disk(beads, [x, y], 4.2 + strokeSeed(key, 'size') / 2 ** 31, [105, 85, 150])
  }
  const setting = guide.point(0.7, 0.65),
    angle = -16 * w + 12 * lag
  for (let j = 0; j < 9; j++) {
    const r = (angle * Math.PI) / 180
    disk(
      beads,
      [setting[0] - j * 5 * Math.sin(r), setting[1] + j * 5 * Math.cos(r)],
      j === 8 ? 11 : 2.6,
      [108, 64, 165]
    )
  }
  const ink = {
    renderer: 'ink-v1',
    id: 'stem',
    seed: strokeSeed({ ...keys, stroke: 'stem' }, 'grain'),
    grain: 0.13,
    hardness: 0.35,
    aspect: 0.86,
    spacing: 0.5,
    opacity: 0.93,
    flow: [
      [0, 0.19],
      [1, 0.22],
    ],
    colors: [
      [0, 255, 227, 188],
      [1, 237, 209, 229],
    ],
  }
  return {
    setting,
    angle,
    layers: [
      { name: 'Woven', rgba },
      {
        name: 'Guide',
        ink,
        part,
        widths: [
          [0, 0],
          [0.4, 4],
          [1, 0],
        ],
      },
      { name: 'Settings', rgba: beads },
    ],
  }
}
export function guideCase(phase) {
  const ground = plane(),
    bar = plane()
  for (let i = 0; i < N * N; i++) {
    ground.set([35, 31, 58, 255], 4 * i)
    const x = i % N
    if (x >= 174 && x < 196)
      bar.set(x === 175 || x === 193 ? [249, 206, 154, 255] : [87, 83, 130, 255], 4 * i)
  }
  return {
    title: 'Ribbon ' + (phase ? 'B' : 'A'),
    width: N,
    height: N,
    groups: [
      { name: 'Ground', count: 1 },
      { name: group, count: 3, compare: true },
      { name: 'Front', count: 1 },
    ],
    layers: [{ name: 'Indigo', rgba: ground }, ...ribbonPose(phase).layers, { name: 'Crossing', rgba: bar }],
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [run, first, second] = process.argv.slice(2)
  if (!/^[a-z0-9-]{1,42}$/.test(run || '')) throw Error('Invalid run label')
  if (!first) {
    console.log(await buildLive(run + '-a', guideCase(0)))
    console.log(await buildLive(run + '-b', guideCase(0.5)))
  } else {
    const pair = await auditGuide(run + '-a', first, run + '-b', second, group)
    const dir = join(runtime, 'loop-' + run)
    await buildGuideLoop(pair, dir, {
      count: 96,
      fps: 24,
      crop: { left: 48, top: 48, right: 512, bottom: 480 },
      pose: ribbonPose,
    })
    await writeFile(join(dir, 'review.html'), await guideHTML(dir, '织带'), { flag: 'wx' })
    console.log(dir, pair.report)
  }
}
