// The same centreline and width envelope at three integer translations.
// First compare coverage at a constant colour. Then turn on colour and grain.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLive } from './build-live.mjs'

export function inkCase() {
  const rgb = [64, 44, 89]
  const widths = [
    [0, 0],
    [0.14, 19],
    [0.31, 44],
    [0.56, 14],
    [0.75, 32],
    [0.97, 3],
    [1, 0],
  ]
  const ink = {
    id: 'wash',
    renderer: 'ink-v1',
    seed: 1974,
    hardness: 0.18,
    aspect: 0.86,
    spacing: 1.25,
    opacity: 0.88,
    flow: [
      [0, 0.08],
      [0.24, 0.14],
      [0.6, 0.04],
      [0.88, 0.16],
      [1, 0.02],
    ],
    grain: 0,
    colors: [
      [0, ...rgb],
      [1, ...rgb],
    ],
  }
  const names = ['01 · 变宽硬笔', '02 · 同色柔笔', '03 · 渐变与颗粒']
  const layers = names.map((name, i) => {
    const p = (x, y) => [x, 128 + 240 * i + y]
    const part = {
      closed: false,
      points: [
        { kind: 'corner', anchor: p(66, 49), incoming: p(66, 49), outgoing: p(286, -107) },
        { kind: 'corner', anchor: p(565, -56), incoming: p(498, 109), outgoing: p(642, -123) },
        { kind: 'corner', anchor: p(958, -12), incoming: p(258, 154), outgoing: p(958, -12) },
      ],
    }
    return {
      name,
      part,
      widths,
      ...(i === 0
        ? { rgb }
        : {
            ink:
              i === 1
                ? ink
                : {
                    ...ink,
                    id: 'tint',
                    grain: 0.36,
                    colors: [
                      [0, 54, 40, 92],
                      [0.27, 126, 88, 183],
                      [0.48, 240, 151, 152],
                      [0.64, 130, 69, 143],
                      [0.86, 56, 116, 166],
                      [1, 78, 201, 202],
                    ],
                  },
          }),
    }
  })
  return {
    title: '墨色 · 同路径三笔',
    width: 1024,
    height: 768,
    layers,
    groups: names.map((name) => ({ name: name + '对照', count: 1, compare: true })),
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  console.log(await buildLive(process.argv[2], inkCase()))
