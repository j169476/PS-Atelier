// Calibrated round tips only. Radius plus spacing/antialias margin forms
// a narrow coverage envelope independent of Photoshop's rasterization.
export function strokeGeometry(geometry) {
  function compile(op) {
    const check = (ok) => {
      if (!ok) throw Error('INVALID_STROKE')
    }
    check(op && Object.keys(op).sort().join(',') === 'assetRevision,curve,keep,op,preset,pressure,target')
    check(
      op.op === 'brush.stroke' &&
        op.target === 'created' &&
        ['hard-round', 'pressure-round'].includes(op.preset)
    )
    check(
      typeof op.assetRevision === 'string' &&
        /^[a-f0-9]{128}$/.test(op.assetRevision) &&
        typeof op.pressure === 'boolean' &&
        typeof op.keep === 'boolean'
    )
    const curve = op.curve
    check(
      Array.isArray(curve) &&
        curve.length === 4 &&
        Array.from(curve).every(
          (p) =>
            Array.isArray(p) &&
            p.length === 2 &&
            Array.from(p).every((n) => Number.isInteger(n) && n >= 0 && n <= 1024)
        )
    )
    const [a, b, c, d] = curve
    check(Math.hypot(d[0] - a[0], d[1] - a[1]) >= 48)
    const { parts } = geometry.transform([
      {
        closed: false,
        points: [
          { kind: 'smooth', anchor: a, incoming: a, outgoing: b },
          { kind: 'smooth', anchor: d, incoming: c, outgoing: d },
        ],
      },
    ])
    const line = geometry.flatten(parts)[0],
      xs = line.map((p) => p[0]),
      ys = line.map((p) => p[1])
    const radius = 20
    const left = Math.floor(Math.min(...xs)) - radius,
      right = Math.ceil(Math.max(...xs)) + radius
    const top = Math.floor(Math.min(...ys)) - radius,
      bottom = Math.ceil(Math.max(...ys)) + radius
    const width = right - left,
      pixels = width * (bottom - top)
    check(left >= 0 && top >= 0 && right <= 1024 && bottom <= 1024 && pixels <= 131072)
    const bounds = { left, right, top, bottom }
    const mask = new Uint8Array(pixels)
    let cost = 0
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1],
        [u, v] = line[i],
        dx = u - x,
        dy = v - y
      const x0 = Math.floor(Math.min(x, u)) - radius,
        x1 = Math.ceil(Math.max(x, u)) + radius
      const y0 = Math.floor(Math.min(y, v)) - radius,
        y1 = Math.ceil(Math.max(y, v)) + radius
      cost += (x1 - x0) * (y1 - y0)
      check(cost <= 1000000)
      for (let row = y0; row < y1; row++)
        for (let col = x0; col < x1; col++) {
          const px = col + 0.5 - x,
            py = row + 0.5 - y
          const t = Math.max(0, Math.min(1, (dx * px + dy * py) / (dx * dx + dy * dy || 1)))
          if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= radius ** 2)
            mask[(row - top) * width + col - left] = 2
        }
    }
    return {
      parts,
      mask,
      area: {
        bounds,
        regions: [bounds],
        pixels,
        pixelCount: 'upperBound',
        bufferBytes: mask.length,
        retainedPaths: Number(op.keep),
        brush: {
          diameter: 32,
          spacing: 25,
          hardness: 100,
          rgb: [40, 40, 40],
          trial: 'rollback',
          preset: op.preset,
          pressure: op.pressure,
        },
      },
    }
  }
  return compile
}

// Same 19 arc-length stations as the Q04 Photoshop UI reference. The
// preflight tolerance is broader than the diagnostic comparison on disk.
export function validTrial(op, values) {
  const tapered = op.preset === 'pressure-round' && op.pressure
  const reference = [
    3.59, 7.01, 9.89, 13.01, 16.04, 19.33, 22.41, 25.33, 28.54, 31.28, 28.44, 25.52, 22.71, 19.19, 16.07,
    13.03, 9.67, 6.99, 3.74,
  ]
  return (
    Array.isArray(values) &&
    values.length === 19 &&
    Array.from(values).every(
      (n, i) => Number.isFinite(n) && Math.abs(n - (tapered ? reference[i] : 32)) <= 1.5
    )
  )
}

export function widths(points, read) {
  function cubic(points, t) {
    const s = 1 - t,
      weights = [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t]
    return [0, 1].map((k) => points.reduce((a, p, i) => a + p[k] * weights[i], 0))
  }
  // Invert sampled arc length rather than spacing the sections by Bezier t.
  const table = [0]
  let last = points[0]
  const n = 1024
  for (let i = 1; i <= n; i++) {
    const p = cubic(points, i / n)
    table.push(table[i - 1] + Math.hypot(p[0] - last[0], p[1] - last[1]))
    last = p
  }
  if (!Number.isFinite(table[n]) || table[n] < 1) throw Error('Degenerate calibration curve')
  return Array.from({ length: 19 }, (_, i) => {
    const distance = (table[n] * (i + 1)) / 20
    const j = table.findIndex((v) => v >= distance)
    const t = (j - 1 + (distance - table[j - 1]) / (table[j] - table[j - 1])) / n
    const [x, y] = cubic(points, t)
    const [a, b] = cubic(points, t + 0.0001)
    const angle = Math.atan2(b - y, a - x)
    let sum = 0
    for (let k = -192; k < 192; k++) {
      const d = (k + 0.5) / 4
      sum += read(x - d * Math.sin(angle), y + d * Math.cos(angle))[3] / (255 * 4)
    }
    return +sum.toFixed(2)
  })
}
