// Pure document-pixel geometry. The panel and Node bundle this same factory.
// Each handle is an absolute point in object space, never a direction vector.
export function pathGeometry() {
  const requirePath = (ok) => {
    if (!ok) throw Error('INVALID_PATH')
  }
  const exact = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys
  const vector = (v, n) =>
    Array.isArray(v) &&
    v.length === n &&
    Array.from(v).every((x) => Number.isFinite(x) && Math.abs(x) <= 65536)
  const identity = [1, 0, 0, 1, 0, 0]
  function inverse(matrix) {
    requirePath(vector(matrix, 6))
    const [a, b, c, d, tx, ty] = matrix
    const det = a * d - b * c
    requirePath(Math.abs(det) > 1e-10 * Math.max(1, a * a + b * b + c * c + d * d))
    return [d, -b, -c, a, c * ty - d * tx, b * tx - a * ty].map((n) => n / det)
  }
  function mapPoint([a, b, c, d, tx, ty], [x, y]) {
    return [a * x + c * y + tx, b * x + d * y + ty]
  }
  function transform(subpaths, matrix = identity) {
    const toLocal = inverse(matrix)
    requirePath(Array.isArray(subpaths) && subpaths.length >= 1 && subpaths.length <= 8)
    let count = 0
    const parts = Array.from(subpaths, (s) => {
      requirePath(
        exact(s, 'closed,points') &&
          typeof s.closed === 'boolean' &&
          Array.isArray(s.points) &&
          s.points.length >= (s.closed ? 3 : 2)
      )
      count += s.points.length
      requirePath(count <= 48)
      const points = Array.from(s.points, (p, index) => {
        requirePath(
          exact(p, 'anchor,incoming,kind,outgoing') || (exact(p, 'anchor,kind') && p.kind === 'corner')
        )
        const { anchor, kind, incoming = anchor, outgoing = anchor } = p
        requirePath(
          ['corner', 'smooth'].includes(kind) && [anchor, incoming, outgoing].every((q) => vector(q, 2))
        )
        if (kind === 'smooth') {
          const [x, y] = anchor,
            u = incoming[0] - x,
            v = incoming[1] - y,
            w = outgoing[0] - x,
            z = outgoing[1] - y
          const first = !s.closed && index === 0,
            last = !s.closed && index === s.points.length - 1
          const single = (first && !u && !v && !!(w || z)) || (last && !w && !z && !!(u || v))
          requirePath(
            single ||
              (u * w + v * z < 0 && Math.abs(u * z - v * w) <= 1e-8 * Math.hypot(u, v) * Math.hypot(w, z))
          )
        }
        const [at, left, right] = [anchor, incoming, outgoing].map((q) => mapPoint(matrix, q))
        return { kind, anchor: at, incoming: left, outgoing: right }
      })
      return { closed: s.closed, points }
    })
    return { parts, toLocal }
  }
  const mid = ([x, y], [u, v]) => [(x + u) / 2, (y + v) / 2]
  function distance([x, y], [a, b], [c, d]) {
    const dx = c - a,
      dy = d - b
    const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(x - a - t * dx, y - b - t * dy)
  }
  // de Casteljau with a finite chord (not its infinite line), so a straight
  // reversal or closed loop is not silently reduced to one short segment.
  function flatten(parts, tolerance = 0.125) {
    requirePath(Number.isFinite(tolerance) && tolerance >= 1 / 1024 && tolerance <= 1)
    let budget = 4096
    return parts.map(({ closed, points }) => {
      const line = [points[0].anchor.slice()]
      function split(a, b, c, d, depth) {
        requirePath(--budget >= 0 && depth <= 20)
        if (Math.max(distance(b, a, d), distance(c, a, d)) <= tolerance) {
          line.push(d.slice())
          return
        }
        const ab = mid(a, b),
          bc = mid(b, c),
          cd = mid(c, d),
          abc = mid(ab, bc),
          bcd = mid(bc, cd),
          m = mid(abc, bcd)
        split(a, ab, abc, m, depth + 1)
        split(m, bcd, cd, d, depth + 1)
      }
      for (let i = 1; i < points.length + Number(closed); i++) {
        const a = points[i - 1],
          b = points[i % points.length]
        split(a.anchor, a.outgoing, b.incoming, b.anchor, 0)
      }
      return line
    })
  }
  // A scanline parity mask plus a one-pixel boundary band. Rely on PS for
  // antialiasing only in that band. No edge is ever joined across subpaths.
  function coverage(lines, bounds) {
    const { left, right, top, bottom } = bounds
    const width = right - left,
      height = bottom - top
    const mask = new Uint8Array(width * height)
    const hits = Array.from({ length: height }, () => [])
    let budget = 1500000
    for (const line of lines)
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1],
          b = line[i]
        const [x, y] = a,
          dx = b[0] - x,
          dy = b[1] - y
        const low = Math.max(top, Math.floor(Math.min(y, b[1]) - 1))
        const high = Math.min(bottom, Math.ceil(Math.max(y, b[1]) + 1))
        for (let row = low; row < high; row++) {
          const cy = row + 0.5
          if (y > cy !== b[1] > cy) hits[row - top].push(x + (dx * (cy - y)) / dy)
          const xAt = (yy) => x + dx * Math.max(0, Math.min(1, (yy - y) / dy))
          const u = dy ? xAt(cy - 1) : x,
            v = dy ? xAt(cy + 1) : b[0]
          const start = Math.max(left, Math.floor(Math.min(u, v) - 1))
          const end = Math.min(right, Math.ceil(Math.max(u, v) + 1))
          budget -= 1 + end - start
          requirePath(budget >= 0)
          for (let col = start; col < end; col++)
            if (distance([col + 0.5, cy], a, b) <= 1) mask[(row - top) * width + col - left] = 2
        }
      }
    for (let row = 0; row < height; row++) {
      const xs = hits[row].sort((a, b) => a - b)
      requirePath(xs.length % 2 === 0)
      for (let i = 0; i < xs.length; i += 2)
        for (let x = Math.ceil(xs[i] - 0.5); x < xs[i + 1] - 0.5; x++) {
          const j = row * width + x - left
          if (mask[j] === 0) mask[j] = 1
        }
    }
    requirePath(mask.includes(1))
    return mask
  }
  function compile(op) {
    requirePath(
      exact(op, 'keep,matrix,op,rgb,subpaths,target') &&
        op.op === 'path.fill' &&
        op.target === 'created' &&
        typeof op.keep === 'boolean'
    )
    requirePath(vector(op.rgb, 3) && op.rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255))
    requirePath(vector(op.matrix, 6))
    const { parts } = transform(op.subpaths, op.matrix)
    let left = 1024,
      top = 1024,
      right = 0,
      bottom = 0,
      rounding = 0
    for (const part of parts) {
      requirePath(part.closed)
      for (const p of part.points) {
        for (const q of [p.anchor, p.incoming, p.outgoing]) {
          requirePath(q.every((n) => n >= 0 && n <= 1024))
          // PSD stores normalized 8.24 coordinates. Snap to its exact grid
          // for the 1024px calibration canvas and disclose the actual loss.
          for (let k = 0; k < 2; k++) {
            const value = Math.round(q[k] * 16384) / 16384
            rounding = Math.max(rounding, Math.abs(value - q[k]))
            q[k] = value
          }
          left = Math.min(left, Math.floor(q[0]))
          top = Math.min(top, Math.floor(q[1]))
          right = Math.max(right, Math.ceil(q[0]))
          bottom = Math.max(bottom, Math.ceil(q[1]))
        }
        if (p.kind === 'smooth')
          requirePath([p.incoming, p.outgoing].every((h) => h.some((v, k) => v !== p.anchor[k])))
      }
    }
    const bounds = { left, top, right, bottom }
    const pixels = (right - left) * (bottom - top)
    requirePath(pixels > 0 && pixels <= 65536)
    const mask = coverage(flatten(parts), bounds)
    return {
      parts,
      mask,
      area: {
        bounds,
        regions: [bounds],
        pixels,
        bufferBytes: mask.length,
        pixelCount: 'upperBound',
        retainedPaths: Number(op.keep),
        maxRoundingPx: rounding,
      },
    }
  }
  return { inverse, mapPoint, transform, flatten, coverage, compile }
}
