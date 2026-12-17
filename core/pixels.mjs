import { ensure, limits, rect } from './contracts.mjs'
export const width = (b) => b.right - b.left
export const height = (b) => b.bottom - b.top
export const area = (b) => width(b) * height(b)
export const canvas = (d) => ({ left: 0, top: 0, right: d.width, bottom: d.height })
export function intersection(a, b) {
  const part = {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  }
  return width(part) > 0 && height(part) > 0 ? part : null
}
export function requestBounds(doc, args, policy) {
  ensure(policy === 'full' || policy === 'region', 'PIXELS_DISABLED')
  const bounds = args.bounds ?? canvas(doc)
  const n = area(bounds)
  ensure(
    width(bounds) > 0 && height(bounds) > 0 && bounds.right <= doc.width && bounds.bottom <= doc.height,
    'INVALID_ARGUMENT'
  )
  if (policy === 'region')
    ensure(args.bounds && n < doc.width * doc.height && n <= limits.regionPixels, 'REGION_REQUIRED')
  ensure(n <= limits.sourcePixels, 'LIMIT_EXCEEDED')
  if (args.scale === 0.5) ensure(width(bounds) % 2 === 0 && height(bounds) % 2 === 0, 'INVALID_ARGUMENT')
  return bounds
}

// The only resampling path. Filter straight RGBA after expanding into document coordinates.
export function halfRgba(bytes, w, h) {
  ensure(w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0 && bytes.length === w * h * 4)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2) {
      const i = 4 * (y * w + x),
        j = i + 4,
        k = i + 4 * w,
        l = k + 4
      const a = bytes[i + 3],
        b = bytes[j + 3],
        c = bytes[k + 3],
        d = bytes[l + 3]
      const alpha = a + b + c + d
      const p = y * w + x * 2
      out[p + 3] = Math.round(alpha / 4)
      if (out[p + 3])
        for (let t = 0; t < 3; t++)
          out[p + t] = Math.round(
            (bytes[i + t] * a + bytes[j + t] * b + bytes[k + t] * c + bytes[l + t] * d) / alpha
          )
    }
  return out
}
export function render(frame, bounds, scale = 1) {
  const w = width(bounds),
    h = height(bounds)
  ensure(w > 0 && h > 0 && w * h <= limits.sourcePixels)
  const out = new Uint8Array(w * h * 4)
  const b = frame.sourceBounds
  if (b === null) ensure(frame.empty === true && !frame.bytes?.length)
  else {
    ensure(rect.safeParse(b).success && width(b) > 0 && height(b) > 0)
    ensure(
      b.left >= bounds.left && b.top >= bounds.top && b.right <= bounds.right && b.bottom <= bounds.bottom
    )
    const { bytes, components } = frame
    ensure(
      frame.level === 0 &&
        (components === 3 || components === 4) &&
        frame.width === width(b) &&
        frame.height === height(b)
    )
    ensure(bytes instanceof Uint8Array && bytes.length === components * area(b))
    let src = 0
    for (let y = b.top; y < b.bottom; y++) {
      let dst = 4 * ((y - bounds.top) * w + (b.left - bounds.left))
      for (let x = b.left; x < b.right; x++) {
        const a = components === 3 ? 255 : bytes[src + 3]
        if (a) {
          out[dst] = bytes[src]
          out[dst + 1] = bytes[src + 1]
          out[dst + 2] = bytes[src + 2]
          out[dst + 3] = a
        }
        src += components
        dst += 4
      }
    }
  }
  return {
    bytes: scale === 0.5 ? halfRgba(out, w, h) : out,
    width: w * scale,
    height: h * scale,
    sourceBounds: b,
    transparentPadding: b === null || area(b) < w * h,
    empty: b === null,
    pixelToDocument: { originX: bounds.left, originY: bounds.top, step: 1 / scale },
  }
}
