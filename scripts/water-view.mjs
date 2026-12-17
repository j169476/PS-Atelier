import { deflateSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { waterPlate, verifyWaterPair } from './audit-water.mjs'
import { waterKernel } from '../core/drawing/water.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'

// Avoid Canvas2D's lossy straight -> premultiplied -> straight conversion
// for translucent source material. Decode bounded byte planes directly.
export async function waterHTML(a, b, config) {
  const { width, height } = verifyWaterPair(a, b, config)
  const { base, foreground } = waterPlate(a, config)
  const pack = (data) => deflateSync(data).toString('base64')
  const front = foreground.map(({ left, top, imageData: im }) => ({
    left,
    top,
    imageData: { width: im.width, height: im.height, data: pack(im.data) },
  }))
  const payload = JSON.stringify({ width, height, config, front, base: pack(base) }).replaceAll(
    '<',
    '\\u003c'
  )
  const html = await readFile(new URL('water-view.html', import.meta.url), 'utf8')
  return html
    .replace('__KERNEL__', () => waterKernel.toString() + '\n' + renderGuideCrop.toString())
    .replace('__DATA__', () => payload)
}
