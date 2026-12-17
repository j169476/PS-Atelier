// Straight 8-bit sRGB, sampled at pixel centers. Endpoints are document
// coordinates. Keep the independent gray coverage separate from RGBA.
export function gradientPlane({ width, height, from, to, stops, kind = 'linear' }) {
  const check = (ok) => {
    if (!ok) throw Error('INVALID_GRADIENT')
  }
  const vec = (v, n) => Array.isArray(v) && v.length === n && Array.from(v).every(Number.isFinite)
  check([width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 2048))
  check(
    ['linear', 'radial'].includes(kind) &&
      [from, to].every((p) => vec(p, 2) && p.every((v) => Math.abs(v) <= 4096))
  )
  const dx = to[0] - from[0],
    dy = to[1] - from[1],
    den = dx * dx + dy * dy
  check(den >= 1e-6)
  check(Array.isArray(stops) && stops.length >= 2 && stops.length <= 16)
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]
    check(vec(stop, 5) && stop.slice(1).every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
    check(i ? stop[0] > stops[i - 1][0] : stop[0] === 0)
  }
  check(stops[stops.length - 1][0] === 1)
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const u = x + 0.5 - from[0],
        v = y + 0.5 - from[1]
      const t = Math.max(
        0,
        Math.min(1, kind === 'linear' ? (u * dx + v * dy) / den : Math.sqrt((u * u + v * v) / den))
      )
      let k = 1
      while (t > stops[k][0]) k++
      const a = stops[k - 1],
        b = stops[k],
        mix = (t - a[0]) / (b[0] - a[0])
      for (let j = 0; j < 4; j++) rgba[i + j] = Math.round(a[j + 1] + (b[j + 1] - a[j + 1]) * mix)
    }
  return rgba
}
