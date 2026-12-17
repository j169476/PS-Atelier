// This factory is embedded verbatim in a trusted Live study. All positions,
// distances and grain coordinates are in document pixels, including tile replay.
export function inkEngine(line, widths, ink, bounds, options = {}) {
  const max = options.studio ? 4096 : 2048,
    tip = options.tip
  const check = (ok) => {
    if (!ok) throw Error('INVALID_INK')
  }
  const range = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi
  const unit = (v) => range(v, 0, 1)
  const exact = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys
  check(exact(ink, 'aspect,colors,flow,grain,hardness,id,opacity,renderer,seed,spacing'))
  const { id, renderer, colors, flow, opacity, grain, hardness, aspect, spacing, seed } = ink
  check(renderer === 'ink-v1' && typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(id))
  check(unit(hardness) && unit(grain) && unit(opacity) && opacity > 0 && range(aspect, 0.25, 1))
  check(Number.isInteger(seed) && range(seed, 0, 0xffffffff) && range(spacing, 0.25, 8))
  check(
    exact(bounds, 'bottom,left,right,top') &&
      Object.values(bounds).every((n) => Number.isInteger(n) && range(n, 0, max))
  )
  bounds = Object.freeze({ ...bounds })
  const w = bounds.right - bounds.left,
    h = bounds.bottom - bounds.top
  check(w > 0 && h > 0 && w * h <= (options.studio ? 12582912 : 1048576))
  function curve(points, n, valid) {
    check(Array.isArray(points) && range(points.length, 2, 24))
    for (let k = 0; k < points.length; k++) {
      const row = points[k]
      check(
        Array.isArray(row) &&
          row.length === n + 1 &&
          unit(row[0]) &&
          (k ? row[0] > points[k - 1][0] : row[0] === 0)
      )
      for (let c = 1; c <= n; c++) check(valid(row[c]))
    }
    check(points[points.length - 1][0] === 1)
    let i = 1
    return (t, c = 1) => {
      while (i < points.length - 1 && t > points[i][0]) i++
      const a = points[i - 1],
        b = points[i]
      return a[c] + (b[c] - a[c]) * ((t - a[0]) / (b[0] - a[0]))
    }
  }
  const pressure = tip?.pressure ? curve(tip.pressure, 1, unit) : () => 1
  const speed = tip?.speed ? curve(tip.speed, 1, unit) : () => 0
  const tile = tip?.paper
  if (tile) check(tile.length >= 2 && tile.every((row) => row.length === tile[0].length && row.length >= 2))
  const texture = tip?.texture
  if (texture) check(texture.every((row) => row.length === texture[0].length))
  const radians = ((tip?.angle ?? 0) * Math.PI) / 180,
    cos = Math.cos(radians),
    sin = Math.sin(radians)
  const jitter = (i) => {
    let v = Math.imul(seed ^ Math.imul(i + 1, 0x9e3779b1), 0x7feb352d)
    return ((v ^ (v >>> 16)) >>> 0) / 2147483648 - 1
  }
  const diameter = curve(widths, 1, (n) => range(n, 0, 48)),
    dose = curve(flow, 1, unit)
  const color = curve(colors, 3, (n) => Number.isInteger(n) && range(n, 0, 255))
  check(Array.isArray(line) && range(line.length, 2, 4097))
  let length = 0
  const segments = []
  for (let i = 0; i < line.length; i++) {
    const p = line[i]
    check(Array.isArray(p) && p.length === 2 && range(p[0], 0, max) && range(p[1], 0, max))
    if (!i) continue
    const [x, y] = line[i - 1],
      dx = p[0] - x,
      dy = p[1] - y,
      d = Math.sqrt(dx * dx + dy * dy)
    if (d > 0) {
      segments.push({ x, y, start: length, u: dx / d, v: dy / d })
      length += d
    }
  }
  check(range(length, 1, 4096))
  // Generate a single ordered sequence before clipping. A tile must receive
  // impressions centred outside its extent, even on a hairpin or a reversal.
  const count = Math.ceil(length / spacing),
    dabs = []
  let seg = 0,
    cost = 0
  for (let i = 0; i <= count; i++) {
    const t = i / count,
      distance = t * length
    while (seg + 1 < segments.length && distance >= segments[seg + 1].start) seg++
    const s = segments[seg],
      r = (diameter(t) * pressure(t)) / 2,
      f = dose(t) * (1 - 0.7 * speed(t))
    if (r <= 0 || f <= 0) continue
    const scatter = (tip?.scatter ?? 0) * r * jitter(i)
    const x = s.x + s.u * (distance - s.start) - s.v * scatter,
      y = s.y + s.v * (distance - s.start) + s.u * scatter
    const left = Math.floor(x - r - 0.5),
      top = Math.floor(y - r - 0.5)
    const right = Math.ceil(x + r + 0.5),
      bottom = Math.ceil(y + r + 0.5)
    cost += (right - left) * (bottom - top)
    check(cost <= 12000000)
    dabs.push({
      i,
      x,
      y,
      u: s.u * cos - s.v * sin,
      v: s.v * cos + s.u * sin,
      r,
      f,
      left,
      top,
      right,
      bottom,
      red: color(t),
      green: color(t, 2),
      blue: color(t, 3),
    })
  }
  check(dabs.length > 0)
  function paper(x, y) {
    let n = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77)
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d)
    n = Math.imul(n ^ (n >>> 15), 0x846ca68b)
    return 1 - (grain * ((n ^ (n >>> 16)) >>> 0)) / 4294967296
  }
  function pen(box = bounds) {
    const { left, top, right, bottom } = box
    check(
      [left, top, right, bottom].every(Number.isInteger) &&
        left >= bounds.left &&
        top >= bounds.top &&
        right <= bounds.right &&
        bottom <= bounds.bottom &&
        right > left &&
        bottom > top
    )
    check((right - left) * (bottom - top) <= 1048576)
    const width = right - left,
      size = width * (bottom - top) * 4
    const mix = new Float32Array(size),
      rgba = new Uint8Array(size)
    let next = 0,
      last = 0
    function stamp(d) {
      const x0 = Math.max(left, d.left),
        x1 = Math.min(right, d.right)
      const y0 = Math.max(top, d.top),
        y1 = Math.min(bottom, d.bottom)
      if (x1 <= x0 || y1 <= y0) return
      const feather = d.r * (1 - hardness)
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const dx = x + 0.5 - d.x,
            dy = y + 0.5 - d.y
          const a = (dx * d.u + dy * d.v) / (aspect * (1 - 0.7 * (tip?.slope ?? 0))),
            b = dy * d.u - dx * d.v
          const dist = Math.sqrt(a * a + b * b)
          // A one-pixel coverage transition remains even for the hardest tip.
          const k = Math.min(1, (d.r + 0.5 - dist) / (1 + feather))
          if (k <= 0) continue
          const at = (v, n) => Math.max(0, Math.min(n - 1, Math.floor((v / d.r + 1) * 0.5 * n)))
          const tex = texture ? texture[at(b, texture.length)][at(a, texture[0].length)] / 255 : 1
          const wet = 1 - (tip?.wet ?? 0) * Math.max(0, 1 - dist / d.r)
          const alpha = d.f * Math.min(1, 2 * d.r * aspect) * k * k * (3 - 2 * k) * tex * wet,
            keep = 1 - alpha
          const j = 4 * ((y - top) * width + x - left)
          // Work in premultiplied sRGB until output. Opacity and grain are
          // applied once to the entire stroke, never fed back into the next dab.
          mix[j] = d.red * alpha + mix[j] * keep
          mix[j + 1] = d.green * alpha + mix[j + 1] * keep
          mix[j + 2] = d.blue * alpha + mix[j + 2] * keep
          mix[j + 3] = alpha + mix[j + 3] * keep
          const total = mix[j + 3],
            out = Math.round(
              total *
                opacity *
                (grain ? paper(x, y) : 1) *
                (tile ? tile[y % tile.length][x % tile[0].length] / 255 : 1) *
                255
            )
          if (!out) continue
          rgba[j] = Math.round(mix[j] / total)
          rgba[j + 1] = Math.round(mix[j + 1] / total)
          rgba[j + 2] = Math.round(mix[j + 2] / total)
          rgba[j + 3] = out
        }
    }
    return {
      advance(progress) {
        check(unit(progress) && progress >= last)
        last = progress
        const end = Math.floor(progress * count)
        while (next < dabs.length && dabs[next].i <= end) stamp(dabs[next++])
        return rgba
      },
    }
  }
  // The visitor can stream tiles without allocating a full float canvas.
  function tiles(side, visit) {
    check(Number.isInteger(side) && range(side, 32, 1024) && typeof visit === 'function')
    for (let top = bounds.top; top < bounds.bottom; top += side)
      for (let left = bounds.left; left < bounds.right; left += side) {
        const box = {
          left,
          top,
          right: Math.min(left + side, bounds.right),
          bottom: Math.min(top + side, bounds.bottom),
        }
        visit(box, pen(box).advance(1))
      }
  }
  return { length, samples: dabs.length, bounds, pen, tiles }
}

export function tiledInk(engine, side) {
  const { bounds } = engine
  const width = bounds.right - bounds.left
  const bytes = new Uint8Array(4 * width * (bounds.bottom - bounds.top))
  engine.tiles(side, ({ left, top, right, bottom }, data) => {
    const stride = 4 * (right - left)
    for (let y = top; y < bottom; y++) {
      const i = stride * (y - top)
      bytes.set(data.subarray(i, i + stride), 4 * ((y - bounds.top) * width + left - bounds.left))
    }
  })
  return bytes
}
