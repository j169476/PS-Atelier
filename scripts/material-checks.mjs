import assert from 'node:assert/strict'

// ag-psd may trim empty borders and keep hidden colors. Require exact
// transparency everywhere and exact RGB at every nonzero alpha.
export function comparePlane(layer, expected, width, height, gray = false) {
  const { left, top, right, bottom, imageData: im } = layer
  assert.ok([left, top, right, bottom].every(Number.isInteger))
  assert.ok(left >= 0 && right <= width && top >= 0 && bottom <= height)
  assert.ok(
    im.width === right - left && im.height === bottom - top && im.data.length === 4 * im.width * im.height
  )
  assert.equal(expected.length, width * height * (gray ? 1 : 4))
  const d = im.data
  let covered = 0,
    partial = 0
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const inside = x >= left && x < right && y >= top && y < bottom
      const k = ((y - top) * im.width + x - left) * 4
      const a = gray ? (inside ? d[k] : layer.defaultColor) : inside ? d[k + 3] : 0
      if (a !== (gray ? expected[i] : expected[i * 4 + 3])) throw Error('Coverage mismatch at ' + x + ',' + y)
      if (!a) continue
      covered++
      if (a !== 255) partial++
      if (!gray)
        for (let c = 0; c < 3; c++)
          if (d[k + c] !== expected[i * 4 + c])
            throw Error(
              'Color mismatch at ' +
                x +
                ',' +
                y +
                ' channel ' +
                c +
                ' got ' +
                d[k + c] +
                ' expected ' +
                expected[i * 4 + c]
            )
    }
  return { covered, partial }
}

export function inspectComposite(data, { width, height, layers }) {
  const [guard, ring, wash, film] = layers
  const blend = (a, b, t) => Math.round(a + (b - a) * t)
  let outside = 0,
    hole = 0,
    inside = 0,
    masked = 0,
    maxError = 0
  assert.equal(data.length, width * height * 4)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const r = Math.hypot(x - 127.5, y - 127.5),
        p = i * 4
      const ink = r >= 30 && r <= 96
      if (data[p + 3] !== 255) throw Error('Composite alpha')
      if (!ink) {
        if (r < 30) hole++
        else outside++
        for (let c = 0; c < 3; c++)
          if (data[p + c] !== guard.rgba[p + c]) throw Error('Protected pixel changed at ' + x + ',' + y)
        continue
      }
      inside++
      if (film.mask[i]) masked++
      for (let c = 0; c < 3; c++) {
        const w = blend(ring.rgba[p + c], wash.rgba[p + c], wash.rgba[p + 3] / 255)
        const v = blend(w, film.rgba[p + c], (film.rgba[p + 3] * film.mask[i]) / 65025)
        maxError = Math.max(maxError, Math.abs(data[p + c] - v))
      }
    }
  // The host quantizes the mask/opacity product and intermediate RGB.
  assert.ok(maxError <= 2, 'Composite channel error ' + maxError)
  return { outside, hole, inside, masked, maxError }
}
