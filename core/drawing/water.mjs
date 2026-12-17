// Same pure sampler for Node and the offline viewer. The source is the
// opaque upper scene. Returned planes have local y=0 at the waterline.
// Coordinates, including wavelength, are document pixels in the water crop.
export function waterKernel() {
  const tau = 2 * Math.PI
  const clip = (t) => Math.max(0, Math.min(1, t))
  const byte = (t) => Math.min(255, Math.max(0, Math.round(t)))
  const check = (ok) => {
    if (!ok) throw Error('INVALID_WATER')
  }
  const size = (n) => Number.isInteger(n) && n > 0 && n <= 2048
  function prepare({ width, height, rows, source, sunX, stretch = 0.38, mask }) {
    check(
      [width, height, rows].every(size) &&
        height + rows <= 2048 &&
        Number.isFinite(sunX) &&
        sunX >= 0 &&
        sunX < width
    )
    check(
      source instanceof Uint8Array &&
        source.length === width * height * 4 &&
        stretch >= 0.1 &&
        stretch <= 1 &&
        Number.isFinite(stretch)
    )
    check(mask === undefined || (mask instanceof Uint8Array && mask.length === width * rows))
    const pixels = new Uint8Array(source)
    for (let i = 3; i < pixels.length; i += 4) check(pixels[i] === 255)
    const receiver = mask ? new Uint8Array(mask) : null
    const scale = width / 1600
    // Axis-compressed circular fronts. The radial envelope keeps the
    // direction defined at the origin and decays with distance.
    function render({ x, y, phase = 0, strength = 1 }) {
      check(
        [x, y, phase, strength].every(Number.isFinite) &&
          x >= 0 &&
          x < width &&
          y >= 0 &&
          y < rows &&
          phase >= 0 &&
          phase <= 1 &&
          strength >= 0 &&
          strength <= 2
      )
      const reflection = new Uint8Array(width * rows * 4),
        crests = new Uint8Array(reflection.length)
      const time = phase === 1 ? 0 : phase * tau
      for (let j = 0, p = 0; j < rows; j++) {
        const v = (j + 0.5) / rows,
          dy = (j + 0.5 - y) / stretch
        const z = j / scale
        const slow = Math.sin(z * 0.131 + time * 2),
          fine = Math.sin(z * 0.68 - time * 4 + 0.77 * slow)
        const distance = height * v,
          travel = 0.33 + v * 0.93
        const base = width * (1.7 + v * 0.8)
        for (let i = 0; i < width; i++, p += 4) {
          const alpha = receiver ? receiver[p / 4] / 255 : 1
          if (!alpha) continue
          const dx = i + 0.5 - x
          const r = Math.sqrt(dx * dx + dy * dy)
          const fall = 1 / (1 + (r * r * 17) / (base * base))
          const front = (tau * r) / (92 * scale) - time * 4
          const ring = Math.sin(front) * fall
          const u = i / scale
          const wind =
            Math.sin(u * 0.019 + slow * 1.42 + z * 0.17 + time) +
            0.65 * Math.sin(u * 0.047 - z * 0.37 - time * 3)
          const light = Math.sin(z * 0.91 + u * 0.023 + wind * 1.4 + time * 3)
          const chop = 0.43 * wind + 0.27 * slow + 0.19 * fine + 0.12 * light
          const amp = strength * scale * travel
          const sx = Math.min(
            width - 1,
            Math.max(0, i + amp * (6 * chop + (ring * dx * 31) / (r + 12 * scale)))
          )
          const sy = Math.min(
            height - 1,
            Math.max(0, height - 0.5 - distance + amp * (31 * chop + (ring * dy * 67) / (r + 12 * scale)))
          )
          const ix = Math.floor(sx),
            iy = Math.floor(sy),
            a = sx - ix,
            b = sy - iy
          const tl = 4 * (iy * width + ix),
            tr = tl + (ix === width - 1 ? 0 : 4),
            step = iy === height - 1 ? 0 : width * 4
          for (let c = 0; c < 3; c++) {
            const top = pixels[tl + c] * (1 - a) + pixels[tr + c] * a
            const bottom = pixels[tl + step + c] * (1 - a) + pixels[tr + step + c] * a
            reflection[p + c] = byte((top * (1 - b) + bottom * b) * (0.84 + c * 0.064) + c * 4)
          }
          reflection[p + 3] = byte(
            alpha * (202 - 113 * v) * clip(1 + strength * (chop * 0.22 - 0.42 * Math.max(0, light - 0.37)))
          )
          const strip = (i - sunX + wind * 27 * scale) / (scale * (82 + v * 172))
          const gold = 1 / (1 + strip * strip)
          const glint = clip((light + 0.43 * wind + 0.47 * slow - 1.31) * 3)
          const arcs = clip((Math.cos(front) + 0.12 * wind - 0.89) * 7) * fall
          const shine =
            strength *
            (glint * (0.21 + 0.79 * gold) + arcs * (0.56 + 0.31 * chop) + 0.04 * clip(0.5 * wind + 0.4))
          const amount = byte(244 * clip(shine) * alpha)
          if (amount) {
            crests[p] = byte(130 + gold * 125 + arcs * 75)
            crests[p + 1] = byte(194 + gold * 24 + arcs * 40)
            crests[p + 2] = byte(238 - gold * 83)
            crests[p + 3] = amount
          }
        }
      }
      return { reflection, crests }
    }
    return render
  }
  return { prepare }
}
