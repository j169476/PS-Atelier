// A bounded edit keeps its original layer extent. At the hair tip the
// smooth inverse displacement vanishes at the ellipse and so does its slope.
function ensure(valid, code = 'INVALID_RETOUCH') {
  if (!valid) throw Error(code)
}

// Limit connectivity to the local window. Strands often meet again at
// their root, well outside it. A rectangular crop alone can move both.
export function tipComponent(layer, target) {
  const {
    region: r,
    seed: [x, y],
  } = target
  const {
    left,
    top,
    imageData: { width, height, data },
  } = layer
  const index = (x, y) => (y - top) * width + x - left
  const inside = (x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom
  ensure(r.left >= left && r.right <= left + width && r.top >= top && r.bottom <= top + height)
  ensure(inside(x, y) && data[4 * index(x, y) + 3] > 0, 'PROTECTED')
  const selected = new Uint8Array(width * height)
  const queue = [index(x, y)]
  selected[queue[0]] = 1
  for (let k = 0; k < queue.length; k++) {
    const at = queue[k],
      u = left + (at % width),
      v = top + Math.floor(at / width)
    for (let j = v - 1; j <= v + 1; j++)
      for (let i = u - 1; i <= u + 1; i++) {
        const n = index(i, j)
        if (inside(i, j) && !selected[n] && data[4 * n + 3]) {
          selected[n] = 1
          queue.push(n)
        }
      }
  }
  return selected
}
export function retouchLayer(layer, target) {
  const { left, top, right, bottom, imageData: im } = layer
  const { width, height, data } = im
  const r = target.region
  ensure(width === right - left && height === bottom - top && data.length === 4 * width * height)
  const pixels = Uint8Array.from(data)
  const dx = (r.right - r.left) / 2,
    dy = (r.bottom - r.top) / 2
  ensure(dx > 0 && dy > 0)
  if (target.kind === 'tip') {
    ensure(r.left >= left && r.top >= top && r.right <= right && r.bottom <= bottom)
    ensure(Math.hypot(target.shift[0] / dx, target.shift[1] / dy) < 0.58)
  }
  const guard = target.protect
  if (target.kind === 'tip') {
    ensure(
      guard &&
        guard.left >= r.left &&
        guard.top >= r.top &&
        guard.right <= r.right &&
        guard.bottom <= r.bottom &&
        guard.right > guard.left &&
        guard.bottom > guard.top
    )
  }
  const selected = target.kind === 'tip' ? tipComponent(layer, target) : null
  if (selected) {
    let protectedInk = 0
    for (let y = guard.top; y < guard.bottom; y++)
      for (let x = guard.left; x < guard.right; x++) {
        const j = (y - top) * width + x - left
        ensure(!selected[j], 'PROTECTED')
        if (data[4 * j + 3]) protectedInk++
      }
    ensure(protectedInk > 0, 'PROTECTED')
  }
  let changed = 0
  for (let y = Math.max(top, r.top); y < Math.min(bottom, r.bottom); y++)
    for (let x = Math.max(left, r.left); x < Math.min(right, r.right); x++) {
      const i = 4 * ((y - top) * width + x - left)
      if (target.kind === 'light') {
        if (!data[i + 3]) continue
        // Tint emitted light in place. Keep all alpha, including the faint halo.
        const power = Math.max(data[i], data[i + 1], data[i + 2])
        for (let c = 0; c < 3; c++) pixels[i + c] = Math.round((power * target.tint[c]) / 255)
      } else {
        ensure(target.kind === 'tip')
        if (x >= guard.left && x < guard.right && y >= guard.top && y < guard.bottom) continue
        const u = (x + 0.5 - r.left) / dx - 1,
          v = (y + 0.5 - r.top) / dy - 1
        const f = 1 - u * u - v * v
        if (f <= 0 || (data[i + 3] && !selected[i / 4])) continue
        const sx = Math.min(r.right - 1, Math.max(r.left, x - target.shift[0] * f * f))
        const sy = Math.min(r.bottom - 1, Math.max(r.top, y - target.shift[1] * f * f))
        const x0 = Math.floor(sx),
          y0 = Math.floor(sy)
        ensure(x0 >= r.left && y0 >= r.top && x0 + 1 <= r.right && y0 + 1 <= r.bottom)
        let a = 0,
          red = 0,
          green = 0,
          blue = 0
        for (let row = 0; row <= 1; row++)
          for (let col = 0; col <= 1; col++) {
            const w = (col ? sx - x0 : 1 - (sx - x0)) * (row ? sy - y0 : 1 - (sy - y0))
            if (w <= 0) continue
            ensure(y0 + row < r.bottom && x0 + col < r.right)
            const j = 4 * ((y0 + row - top) * width + x0 + col - left)
            if (!selected[j / 4]) continue
            const alpha = w * data[j + 3]
            a += alpha
            red += alpha * data[j]
            green += alpha * data[j + 1]
            blue += alpha * data[j + 2]
          }
        if (Math.round(a))
          pixels.set([Math.round(red / a), Math.round(green / a), Math.round(blue / a), Math.round(a)], i)
        else if (data[i + 3]) pixels.fill(0, i, i + 4)
      }
      if (
        pixels[i] !== data[i] ||
        pixels[i + 1] !== data[i + 1] ||
        pixels[i + 2] !== data[i + 2] ||
        pixels[i + 3] !== data[i + 3]
      )
        changed++
    }
  ensure(changed > 0, 'PROTECTED')
  return pixels
}
