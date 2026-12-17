// Recompute each hidden-group delta from the saved PSD composite and the
// corresponding Photoshop capture. Check the actual alpha footprint, not
// just bounding rectangles. Normal visible pixel layers only.
export function verifyMaterialCrop(image, children, proof, crop) {
  const check = (ok) => {
    if (!ok) throw Error('INVALID_MATERIAL_EVIDENCE')
  }
  const { width, height, data } = image
  check(
    Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      width <= 2048 &&
      height <= 2048
  )
  check(data.length === width * height * 4 && children.length > 0)
  const { changed, peak, bounds: b } = proof
  if (changed === 0) {
    check(peak === 0 && !b && !crop && !proof.file)
    return { changed: 0, peak: 0 }
  }
  check(
    b &&
      [b.left, b.top, b.right, b.bottom].every(Number.isInteger) &&
      b.left >= 0 &&
      b.top >= 0 &&
      b.right <= width &&
      b.bottom <= height &&
      b.right > b.left &&
      b.bottom > b.top
  )
  const w = b.right - b.left,
    h = b.bottom - b.top
  check(crop instanceof Uint8Array && crop.length === w * h * 3)
  const mask = new Uint8Array(w * h)
  for (const l of children) {
    const im = l.imageData
    check(
      !l.hidden &&
        l.blendMode === 'normal' &&
        im &&
        im.width === l.right - l.left &&
        im.height === l.bottom - l.top &&
        im.data.length === 4 * im.width * im.height &&
        l.left >= 0 &&
        l.top >= 0 &&
        l.right <= width &&
        l.bottom <= height
    )
    for (let y = Math.max(b.top, l.top); y < Math.min(l.bottom, b.bottom); y++)
      for (let x = Math.max(b.left, l.left); x < Math.min(l.right, b.right); x++)
        if (im.data[((y - l.top) * im.width + x - l.left) * 4 + 3]) mask[(y - b.top) * w + x - b.left] = 1
  }
  let count = 0,
    max = 0,
    edges = 0
  for (let y = 0, k = 0; y < h; y++)
    for (let x = 0; x < w; x++, k++) {
      const i = ((y + b.top) * width + x + b.left) * 4
      const d = Math.max(
        Math.abs(data[i] - crop[3 * k]),
        Math.abs(data[i + 1] - crop[3 * k + 1]),
        Math.abs(data[i + 2] - crop[3 * k + 2])
      )
      if (d === 0) continue
      if (!mask[k]) throw Error('MATERIAL_SPILL at ' + (x + b.left) + ',' + (y + b.top))
      if (x === 0) edges |= 1
      if (x === w - 1) edges |= 2
      if (y === 0) edges |= 4
      if (y === h - 1) edges |= 8
      count++
      max = Math.max(max, d)
    }
  check(edges === 15 && count === changed && max === peak)
  return { changed: count, peak: max, bounds: b }
}
