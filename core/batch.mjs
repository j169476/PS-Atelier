// Bundled verbatim into UXP. Both ends independently reject malformed operations
// before allocating a buffer or acquiring a Photoshop history suspension.
export function layout(ops, compilePath, compileStroke, compileOutline) {
  const exact = (v, keys) => v && typeof v === 'object' && Object.keys(v).sort().join(',') === keys
  if (!Array.isArray(ops) || !ops.length || ops.length > 9) return null
  const create = ops[0]
  if (
    !exact(create, 'name,op,position') ||
    create.op !== 'layer.create' ||
    create.position !== 'top' ||
    typeof create.name !== 'string' ||
    !create.name.trim() ||
    create.name !== create.name.trim() ||
    create.name.length > 64 ||
    /[\x00-\x1f\x7f\u2028\u2029]/.test(create.name)
  )
    return null
  const compile =
    ops[1]?.op === 'path.stroke'
      ? compileOutline
      : ops[1]?.op === 'brush.stroke'
        ? compileStroke
        : ops[1]?.op === 'path.fill'
          ? compilePath
          : null
  if (ops.length === 2 && compile) {
    try {
      return compile(ops[1]).area
    } catch {
      return null
    }
  }
  const regions = []
  let bounds = null,
    pixels = 0
  for (const fill of ops.slice(1)) {
    if (
      !exact(fill, 'bounds,op,rgb,target') ||
      fill.op !== 'pixel.fillRect' ||
      fill.target !== 'created' ||
      !Array.isArray(fill.rgb) ||
      fill.rgb.length !== 3 ||
      !fill.rgb.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    )
      return null
    const b = fill.bounds
    if (
      !exact(b, 'bottom,left,right,top') ||
      !Object.values(b).every(Number.isInteger) ||
      b.left < 0 ||
      b.top < 0 ||
      b.right > 1024 ||
      b.bottom > 1024 ||
      b.left >= b.right ||
      b.top >= b.bottom
    )
      return null
    if (regions.some((r) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top))
      return null
    bounds = bounds
      ? {
          left: Math.min(bounds.left, b.left),
          top: Math.min(bounds.top, b.top),
          right: Math.max(bounds.right, b.right),
          bottom: Math.max(bounds.bottom, b.bottom),
        }
      : { ...b }
    regions.push({ ...b })
    pixels += (b.right - b.left) * (b.bottom - b.top)
  }
  const area = bounds ? (bounds.right - bounds.left) * (bounds.bottom - bounds.top) : 0
  if (area > 65536) return null
  return { bounds, regions, pixels, bufferBytes: area * 4 }
}
