// Pure calibration inputs, shared by the offline verifier and isolated UXP probe.
export function rangeFixtures() {
  const srgb = 'sRGB IEC61966-2.1',
    wide = 'Adobe RGB (1998)'
  const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height })
  function setup(mode) {
    const width = {
      depth: 544,
      wide: 544,
      mixed: 544,
      large: 32768,
      boards: 320,
      perf1: 1024,
      perf2: 2048,
      perf4: 4096,
    }[mode]
    if (!Number.isInteger(width)) throw Error('INVALID_FIXTURE')
    return {
      width,
      height: mode.startsWith('perf') ? width : mode === 'large' ? 256 : mode === 'boards' ? 240 : 352,
      depth: ['depth', 'mixed'].includes(mode) ? 16 : 8,
      profile: ['mixed', 'wide'].includes(mode) ? wide : srgb,
    }
  }
  function block(b, depth, rgba, pixel) {
    const n = rgba ? 4 : 3
    const width = b.right - b.left,
      height = b.bottom - b.top
    const data = depth === 16 ? new Uint16Array(width * height * n) : new Uint8Array(width * height * n)
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0; x < width; x++, i++) data.set(pixel(i, x, y), n * i)
    return { data, b, n, width, height }
  }
  function chart(mode) {
    const { depth } = setup(mode),
      max = depth === 16 ? 32768 : 255
    const grey = (v) => [v, v, v]
    const ramp = (full, left) => ({
      ...block(rect(left, 12, 256, 256), depth, false, (i, x, y) => {
        if (depth === 16) return grey(full ? i : Math.min(i, 32768))
        return full ? [x, y, (x * 7 + y * 13) % 256] : grey(x)
      }),
      full: full && depth === 16,
    })
    const bars = block(rect(8, 282, 528, 56), depth, true, (_, x) => {
      const v = x % 132,
        a = Math.floor(x / 132)
      const c = [0.14, 0.32, 0.58]
      c[Math.floor(v / 44)] = 0.91
      return [...c.map((k) => Math.round(k * max)), Math.round(max * [0.125, 0.25, 0.5, 1][a])]
    })
    return [ramp(false, 8), ramp(true, 280), bars]
  }
  function marks(width, height, variant = 0) {
    const size = 32
    return [
      [0, 0],
      [width - size, 0],
      [0, height - size],
      [width - size, height - size],
      [Math.floor(width / 2) - 16, Math.floor(height / 2) - 16],
    ].map(([x, y], i) =>
      block(rect(x, y, size, size), 8, false, () => [29 + i * 41, 61 + variant * 101, 224 - i * 31])
    )
  }
  function workload(count, index, left, top) {
    if (![10, 100, 500].includes(count) || !Number.isInteger(index) || index < 0 || index > 1024)
      throw Error('INVALID_BATCH')
    const size = 256,
      data = new Uint8Array(size * size * 3).fill(255)
    // Two connected line segments per trajectory, DDA in a fixed local tile.
    for (let i = 0; i < count; i++) {
      const u = i + index * 31
      const point = (k) => [
        4 + ((u * 157 + k * 41) % 248),
        4 + ((u * 71 + Math.floor(u / 248) * 13 + k * k * 53) % 248),
      ]
      let [x, y] = point(0)
      for (let k = 1; k <= 2; k++) {
        const [a, b] = point(k),
          n = Math.max(Math.abs(a - x), Math.abs(b - y))
        for (let j = 0; j <= n; j++) {
          const p = 3 * (Math.round(y + ((b - y) * j) / n) * size + Math.round(x + ((a - x) * j) / n))
          data[p] = 32 + (u % 161)
          data[p + 1] = 64 + (u % 128)
          data[p + 2] = 96 + k * 55
        }
        x = a
        y = b
      }
    }
    return { width: size, height: size, b: rect(left, top, size, size), n: 3, data }
  }
  return { setup, chart, marks, rect, srgb, wide, workload }
}
