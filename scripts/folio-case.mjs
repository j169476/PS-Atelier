// Exercise all four edges and rows straddling each 8 MiB strip boundary.
import { variantCase } from './variant-case.mjs'
import { buildLive } from './build-live.mjs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export function folioCase() {
  const spec = variantCase()
  const width = 4096,
    height = 2304
  for (const [k, l] of spec.layers.entries()) {
    const out = Buffer.alloc(width * height * 4)
    if (!k)
      for (let y = 0; y < height; y++) {
        out.fill(Buffer.from([y % 251, 98, 201, 255]), y * width * 4, (y + 1) * width * 4)
        out.set([244, y % 256, 143, 255], 4 * ((y + 1) * width - 1))
      }
    for (let i = 0; i < 128; i++) out.set(l.rgba.subarray(i * 512, (i + 1) * 512), 4 * i * width)
    l.rgba = out
  }
  return { ...spec, width, height, stages: [2, 11] }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  console.log(await buildLive(process.argv[2], folioCase()))
