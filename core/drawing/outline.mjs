// Included verbatim in the panel. Each straight span sweeps a trapezoid.
// Union the sweeps and outer sectors before using Photoshop's parity fill.
export function outlineGeometry(geometry, lib, digest) {
  const grid = 16384
  const check = (ok) => {
    if (!ok) throw Error('INVALID_OUTLINE')
  }
  const point = (x, y) => ({ X: Math.round(x * grid), Y: Math.round(y * grid) })
  const offset = (p, v, sign) => ({ X: p.X + v.X * sign, Y: p.Y + v.Y * sign })
  const same = (a, b) => a.X === b.X && a.Y === b.Y
  function compile(op) {
    check(op && Object.keys(op).sort().join(',') === 'caps,center,keep,op,rgb,target,widths')
    const { caps, center, rgb, widths } = op
    check(op.op === 'path.stroke' && op.target === 'created' && typeof op.keep === 'boolean')
    check(
      Array.isArray(rgb) &&
        rgb.length === 3 &&
        Array.from(rgb).every((x) => Number.isInteger(x) && x >= 0 && x <= 255)
    )
    check(center && Array.isArray(center.points) && center.points.length <= 16)
    const { parts } = geometry.transform([center])
    const source = parts[0],
      closed = source.closed
    for (const p of source.points)
      for (const q of [p.anchor, p.incoming, p.outgoing]) check(q.every((n) => n >= 0 && n <= 1024))
    if (!closed) {
      const a = source.points[0],
        b = source.points[source.points.length - 1]
      check(a.incoming.every((n, i) => n === a.anchor[i]) && b.outgoing.every((n, i) => n === b.anchor[i]))
    }
    check(Array.isArray(widths) && widths.length >= 2 && widths.length <= 16)
    for (let i = 0; i < widths.length; i++) {
      const pair = widths[i]
      check(Array.isArray(pair) && pair.length === 2 && Array.from(pair).every(Number.isFinite))
      const [t, w] = pair
      check(t >= 0 && t <= 1 && w >= 0 && w <= 64)
      if (i) check(t > widths[i - 1][0])
      if (i && i + 1 < widths.length) check(w > 0)
    }
    const end = widths[widths.length - 1]
    check(widths[0][0] === 0 && end[0] === 1 && Array.isArray(caps))
    if (closed) check(caps.length === 0 && widths[0][1] > 0 && end[1] === widths[0][1])
    else {
      check(caps.length === 2)
      for (const i of [0, 1])
        check(
          ['round', 'flat', 'tip'].includes(caps[i]) &&
            (caps[i] === 'tip') === ((i ? end : widths[0])[1] === 0)
        )
    }
    // Use arc length, not Bezier t. Keep every width knot and every turn.
    // Repeated anchors have no direction and do not consume arc length.
    const line = geometry.flatten(parts, 1 / 16)[0],
      samples = []
    let length = 0
    for (const p of line) {
      if (samples.length) {
        const q = samples[samples.length - 1].p
        const d = Math.hypot(p[0] - q[0], p[1] - q[1])
        if (d < 1 / grid) continue
        length += d
      }
      samples.push({ p, d: length })
    }
    check(length >= 1 && length <= 2048 && samples.length <= 161)
    let knot = 1
    const nodes = []
    function add(p, width) {
      const at = point(...p)
      if (nodes.length && same(at, nodes[nodes.length - 1].at)) {
        check(Math.abs(nodes[nodes.length - 1].r - width / 2) < 1 / grid)
        return
      }
      nodes.push({ at, r: width / 2 })
    }
    add(samples[0].p, widths[0][1])
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1],
        b = samples[i]
      while (knot < widths.length - 1 && widths[knot][0] * length <= b.d) {
        const [t, w] = widths[knot++]
        const f = (t * length - a.d) / (b.d - a.d)
        add(
          a.p.map((x, j) => x + (b.p[j] - x) * f),
          w
        )
      }
      const [t, w] = widths[knot - 1],
        [u, z] = widths[knot]
      add(b.p, i === samples.length - 1 ? end[1] : w + ((z - w) * (b.d / length - t)) / (u - t))
    }
    check(nodes.length >= 2)
    if (closed) check(same(nodes[0].at, nodes[nodes.length - 1].at))
    const polygons = []
    let budget = 4096
    function piece(path) {
      budget -= path.length
      check(budget >= 0)
      const area = lib.Clipper.Area(path)
      if (area) polygons.push(area > 0 ? path : path.reverse())
    }
    // Draw only the exposed sector. A disk at every sample would thicken
    // fast tapers. Stop at the exact integer offsets used by both spans.
    function arc(o, from, to, angle, r, prev, next) {
      if (!r || same(from, to)) return
      const start = Math.atan2(from.Y, from.X)
      const n = Math.max(1, Math.ceil(Math.abs(angle) / Math.min(Math.PI / 4, Math.sqrt(0.4 / r))))
      // Overlap the neighboring spans inside their center triangles.
      // A purely coincident radial seam can split off the join in integer clipping.
      const halfway = (p) => ({ X: Math.round((p.X + o.X) / 2), Y: Math.round((p.Y + o.Y) / 2) })
      const path =
        prev === next ? [halfway(prev), offset(o, from, 1)] : [o, halfway(prev), offset(o, from, 1)]
      for (let i = 1; i < n; i++) {
        const a = start + (angle * i) / n
        path.push(offset(o, point(r * Math.cos(a), r * Math.sin(a)), 1))
      }
      path.push(offset(o, to, 1))
      if (prev !== next) path.push(halfway(next))
      piece(path)
    }
    const negative = (v) => ({ X: -v.X, Y: -v.Y })
    const spans = []
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1],
        b = nodes[i],
        p = a.at,
        q = b.at
      const x = q.X - p.X,
        y = q.Y - p.Y,
        d = Math.hypot(x, y)
      check(d > 0)
      const normal = (r) => point((-y * r) / d, (x * r) / d)
      const left = normal(a.r),
        right = normal(b.r)
      piece([offset(p, left, -1), offset(q, right, -1), offset(q, right, 1), offset(p, left, 1)])
      spans.push({ x, y, left, right })
    }
    for (let i = closed ? 0 : 1; i < spans.length; i++) {
      const a = spans[(i + spans.length - 1) % spans.length],
        b = spans[i]
      const turn = Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)
      if (!turn) continue
      const outer = (v) => (turn > 0 ? negative(v) : v)
      arc(
        nodes[i].at,
        outer(a.right),
        outer(b.left),
        turn,
        nodes[i].r,
        nodes[i ? i - 1 : nodes.length - 2].at,
        nodes[i + 1].at
      )
    }
    if (!closed) {
      const last = nodes[nodes.length - 1],
        a = spans[0].left,
        b = spans[spans.length - 1].right
      if (caps[0] === 'round') arc(nodes[0].at, a, negative(a), Math.PI, nodes[0].r, nodes[1].at, nodes[1].at)
      if (caps[1] === 'round')
        arc(last.at, negative(b), b, Math.PI, last.r, nodes[nodes.length - 2].at, nodes[nodes.length - 2].at)
    }
    const clip = new lib.Clipper(),
      union = []
    // StrictlySimple splits coincident span edges into spurious rings.
    // Merge first, then discard only subpixel stitching artifacts.
    check(clip.AddPaths(polygons, lib.PolyType.ptSubject, true))
    check(clip.Execute(lib.ClipType.ctUnion, union, lib.PolyFillType.pftNonZero, lib.PolyFillType.pftNonZero))
    check(union.length >= 1 && union.length <= 16)
    let vertices = 0,
      left = 1024,
      right = 0,
      top = 1024,
      bottom = 0
    const contours = union.map((raw) => {
      const path = lib.Clipper.CleanPolygon(raw, grid / 32)
      check(path.length >= 3 && (vertices += path.length) <= 512)
      const points = path.map(({ X, Y }) => {
        const anchor = [X / grid, Y / grid]
        check(anchor.every((n) => n >= 0 && n <= 1024))
        left = Math.min(left, Math.floor(anchor[0]))
        right = Math.max(right, Math.ceil(anchor[0]))
        top = Math.min(top, Math.floor(anchor[1]))
        bottom = Math.max(bottom, Math.ceil(anchor[1]))
        return { kind: 'corner', anchor, incoming: anchor.slice(), outgoing: anchor.slice() }
      })
      return { closed: true, points }
    })
    const bounds = { left, top, right, bottom },
      pixels = (right - left) * (bottom - top)
    check(pixels > 0 && pixels <= 131072)
    const lines = contours.map(({ points }) => [...points.map((p) => p.anchor), points[0].anchor])
    const mask = geometry.coverage(lines, bounds)
    const outline = {
      version: 1,
      lengthPx: +length.toFixed(4),
      vertices,
      contours: contours.length,
      holes: union.filter((path) => lib.Clipper.Area(path) < 0).length,
    }
    if (digest) outline.digest = digest(JSON.stringify(lines))
    return {
      parts: contours,
      mask,
      area: {
        bounds,
        regions: [bounds],
        pixels,
        pixelCount: 'upperBound',
        bufferBytes: mask.length,
        retainedPaths: Number(op.keep),
        outline,
      },
    }
  }
  return compile
}
