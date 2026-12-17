import { halfRgba } from '../core/pixels.mjs'

// All geometry is in document pixels. Rectangles are half open.
export function bounds(meta) {
  const { left, top, right, bottom } = meta.sourceBounds
  const scale = 2 ** meta.level
  if (
    !Number.isInteger(meta.level) ||
    meta.level < 0 ||
    ![left, top, right, bottom].every(Number.isFinite) ||
    right <= left ||
    bottom <= top ||
    !(meta.width > 0 && meta.height > 0)
  )
    throw Error('Invalid read bounds')
  return { x: left * scale, y: top * scale, w: (right - left) * scale, h: (bottom - top) * scale }
}
export function pixelReader(meta, bytes) {
  const { x, y, w, h } = bounds(meta)
  const { width, height, components } = meta
  if (components !== 4 || bytes.length !== width * height * 4) throw Error('Expected chunky RGBA8')
  return (u, v) => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) throw Error('Non-finite document coordinate')
    const i = Math.floor(((u - x) * width) / w),
      j = Math.floor(((v - y) * height) / h)
    if (i < 0 || i >= width || j < 0 || j >= height) return [0, 0, 0, 0]
    return Array.from(bytes.subarray(4 * (j * width + i), 4 * (j * width + i + 1)))
  }
}
// Filter only 1:1 samples. Weight RGB by alpha to keep invisible white out of edge colors.
export function halfSize(meta, bytes) {
  const { width, height } = meta
  const area = bounds(meta)
  if (
    area.w !== width ||
    area.h !== height ||
    meta.level !== 0 ||
    width % 2 ||
    height % 2 ||
    bytes.length !== 4 * width * height ||
    meta.components !== 4
  )
    throw Error('Expected even 1:1 RGBA')
  const out = Buffer.from(halfRgba(bytes, width, height))
  return { meta: { ...meta, width: width / 2, height: height / 2, bytes: out.length }, bytes: out }
}
export { widths } from '../core/drawing/stroke.mjs'
