import { lightViews } from './light.mjs'

// Caller checks the white background, layer order, IDs, blend modes and
// every source plane against the bundle. For each pixel, track the previous
// views allowed to differ from this one. An opaque unchanged
// layer cancels all dependence on lower layers, even inside a small hole.
export function verifyLightViews({ width, height, groups, lighting, frames }) {
  const views = [{ name: '左光 · 浅底', hide: [], show: [] }, ...lightViews(lighting, groups)]
  return verifyComposites({ width, height, groups, frames, views })
}

export function verifyComposites({ width, height, groups, frames, views }) {
  const check = (ok) => {
    if (!ok) throw Error('INVALID_LIGHT_EVIDENCE')
  }
  check(views.length >= 1 && views.length <= 8)
  const size = width * height
  check(
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 4096) &&
      width * height <= 12 * 1024 * 1024
  )
  check(
    frames.length === views.length && frames.every((f) => f instanceof Uint8Array && f.length === 3 * size)
  )
  const visible = views.map((v) =>
    groups.map((g) => v.show.includes(g.name) || (!g.hidden && !v.hide.includes(g.name)))
  )
  return views.map(({ name }, index) => {
    const rgb = new Uint8Array(3 * size).fill(255)
    const possible = new Uint8Array(size)
    for (const [k, g] of groups.entries()) {
      const active = visible[index][k]
      let differences = 0
      for (let j = 0; j < index; j++) if (active !== visible[j][k]) differences |= 1 << j
      if (!active && !differences) continue
      for (const { left, top, imageData: im } of g.children) {
        check(
          im &&
            [left, top, im.width, im.height].every(Number.isInteger) &&
            left >= 0 &&
            top >= 0 &&
            im.width > 0 &&
            im.height > 0 &&
            left + im.width <= width &&
            top + im.height <= height &&
            im.data.length === im.width * im.height * 4
        )
        const data = im.data
        for (let y = 0, p = 0; y < im.height; y++)
          for (let x = 0, i = (top + y) * width + left; x < im.width; x++, i++, p += 4) {
            const a = data[p + 3]
            if (a === 0) continue
            if (active && a === 255) possible[i] = 0
            possible[i] |= differences
            if (active)
              for (let c = 0; c < 3; c++) {
                const n = 3 * i + c
                rgb[n] = Math.round(rgb[n] + ((data[p + c] - rgb[n]) * a) / 255)
              }
          }
      }
    }
    let peakError = 0,
      total = 0
    const changed = Array(index).fill(0),
      fixed = Array(index).fill(0)
    const actual = frames[index]
    for (let i = 0; i < rgb.length; i++) {
      const d = Math.abs(rgb[i] - actual[i])
      peakError = Math.max(peakError, d)
      total += d
    }
    for (let i = 0; i < size; i++) {
      const p = i * 3
      for (let j = 0; j < index; j++) {
        const before = frames[j]
        const same =
          before[p] === actual[p] && before[p + 1] === actual[p + 1] && before[p + 2] === actual[p + 2]
        if (!(possible[i] & (1 << j))) {
          if (!same) throw Error('LIGHT_SPILL at ' + (i % width) + ',' + Math.floor(i / width))
          fixed[j]++
        }
        if (!same) changed[j]++
      }
    }
    // The supported 8-bit host matches round-to-nearest at each layer exactly.
    const meanError = total / rgb.length
    if (peakError !== 0) throw Error('LIGHT_COMPOSITE ' + index + ' ' + peakError + ' ' + meanError)
    check(changed.every((n) => n > 0))
    return { name, changed, fixed, peakError, meanError }
  })
}
