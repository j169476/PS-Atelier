// Composite an audited stack of normal, straight-alpha sRGB layers into
// an opaque crop. Bounds in the layer record stay in document coordinates.
export function renderGuideCrop(layers, { left, top, right, bottom }, base) {
  const width = right - left,
    height = bottom - top
  const check = (ok) => {
    if (!ok) throw Error('INVALID_GUIDE_CROP')
  }
  check(
    [left, top, right, bottom].every(Number.isInteger) &&
      left >= 0 &&
      top >= 0 &&
      right <= 2048 &&
      bottom <= 2048 &&
      width > 0 &&
      height > 0
  )
  check(Array.isArray(layers) && layers.length <= 65)
  const bytes = width * height * 4
  check(base === undefined || (base instanceof Uint8Array && base.length === bytes))
  const out = base ? Uint8Array.from(base) : new Uint8Array(bytes).fill(255)
  for (const l of layers) {
    const im = l.imageData
    check(
      im &&
        [l.left, l.top, im.width, im.height].every(Number.isInteger) &&
        im.width > 0 &&
        im.height > 0 &&
        im.data.length === im.width * im.height * 4
    )
    const x0 = Math.max(left, l.left),
      x1 = Math.min(right, l.left + im.width)
    for (let y = Math.max(top, l.top); y < Math.min(bottom, l.top + im.height); y++) {
      let p = 4 * ((y - l.top) * im.width + x0 - l.left),
        q = 4 * ((y - top) * width + x0 - left)
      for (let x = x0; x < x1; x++, p += 4, q += 4) {
        const a = im.data[p + 3]
        if (!a) continue
        for (let c = 0; c < 3; c++)
          out[q + c] = Math.round(out[q + c] + ((im.data[p + c] - out[q + c]) * a) / 255)
      }
    }
  }
  return out
}
