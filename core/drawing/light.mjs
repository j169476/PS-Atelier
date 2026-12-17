// Positive distances are inside. The lit side never receives any blur.
// Radius can vary along one contour and collapse to a sharp cusp.
export function oneSidedEdge(distance, radius) {
  if (!Number.isFinite(distance) || !Number.isFinite(radius) || radius < 0) throw Error('INVALID_EDGE')
  if (distance <= 0) return 0
  if (distance >= radius) return 1
  const t = distance / radius
  return t * t * (3 - 2 * t)
}

// Half width at half maximum, in the same units as the signed offset.
export function highlight(offset, halfWidth) {
  if (!Number.isFinite(offset) || !(halfWidth > 0 && Number.isFinite(halfWidth))) throw Error('INVALID_LOBE')
  return 2 ** -((offset / halfWidth) ** 2)
}

// Sample towards the light, inside the silhouette only. Fractional offsets
// preserve thin glints. Mask and occluder are independent 8-bit coverages.
// Outside the canvas extend the edge so a crop cannot invent a highlight.
export function directionalRim({ width, height, mask, occluder, light, reach }) {
  if (
    ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 4096) ||
    width * height > 12 * 1024 * 1024 ||
    ![mask, occluder].every((m) => m instanceof Uint8Array && m.length === width * height) ||
    !Array.isArray(light) ||
    light.length !== 2 ||
    !Number.isFinite(light[0]) ||
    !Number.isFinite(light[1]) ||
    !(reach > 0 && reach <= 96 && Number.isFinite(reach))
  )
    throw Error('INVALID_RIM')
  const length = Math.hypot(...light)
  if (!length || !Number.isFinite(length)) throw Error('INVALID_RIM')
  const dx = (light[0] / length) * reach,
    dy = (light[1] / length) * reach
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const v = Math.min(height - 1, Math.max(0, y + dy))
    const t = Math.floor(v),
      b = Math.min(t + 1, height - 1)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (!mask[i] || occluder[i] === 255) continue
      const u = Math.min(width - 1, Math.max(0, x + dx))
      const l = Math.floor(u),
        r = Math.min(l + 1, width - 1)
      const a = mask[t * width + l] * (1 - u + l) + mask[t * width + r] * (u - l)
      const c = mask[b * width + l] * (1 - u + l) + mask[b * width + r] * (u - l)
      const exposed = 255 - (a + (c - a) * (v - t))
      result[i] = Math.round((mask[i] * exposed * (255 - occluder[i])) / 65025)
    }
  }
  return result
}

// Also embedded verbatim in Live. Only the three nominated groups may change.
export function lightViews({ left, right, dark }, groups) {
  if (
    new Set([left, right, dark]).size !== 3 ||
    !Array.isArray(groups) ||
    groups.some((g) => g.compare) ||
    [left, right, dark].some((name) => groups.find((g) => g.name === name)?.hidden !== (name !== left))
  )
    throw Error('INVALID_LIGHTING')
  return [
    { name: '右光 · 浅底', hide: [left], show: [right] },
    { name: '左光 · 深底', hide: [], show: [dark] },
    { name: '右光 · 深底', hide: [left], show: [right, dark] },
  ]
}
