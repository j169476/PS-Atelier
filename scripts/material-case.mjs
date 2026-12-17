import { gradientPlane } from '../core/drawing/gradient.mjs'
// Four corner sentinels, an untouched hole, an opaque ring with a clipped
// highlight, and a partial-alpha film restricted by a separate gray mask.
export function materialCase() {
  const width = 256,
    height = 256,
    size = width * height
  const guard = new Uint8Array(size * 4),
    ring = new Uint8Array(size * 4)
  const mask = new Uint8Array(size),
    selection = new Uint8Array(size)
  const shades = [
    [23, 106, 87],
    [88, 38, 120],
    [222, 123, 65],
    [74, 117, 211],
  ]
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const r = Math.hypot(x - 127.5, y - 127.5)
      const edge = (x < 12 || x >= 244) && (y < 12 || y >= 244)
      guard.set([...(edge ? shades[Number(x > 128) + 2 * Number(y > 128)] : [240, 238, 248]), 255], i * 4)
      if (r >= 30 && r <= 96) ring.set([57, 46, 103, 255], i * 4)
      if (r > 33 && r < 92 && x >= 72 && x < 184 && y < 126)
        mask[i] = Math.min(255, Math.max(0, Math.round((y - 35) * 4)))
      if (x >= 18 && x < 238 && y >= 16 && y < 237) selection[i] = Math.min(255, (x - 17) * 4, (238 - x) * 5)
    }
  const plane = (from, to, stops, kind) => gradientPlane({ width, height, from, to, stops, kind })
  const wash = plane(
    [0, 0],
    [0, 256],
    [
      [0, 111, 90, 220, 40],
      [0.6, 74, 166, 200, 212],
      [1, 244, 233, 247, 160],
    ]
  )
  const light = plane(
    [120, 46],
    [191, 46],
    [
      [0, 255, 255, 240, 210],
      [1, 229, 189, 248, 42],
    ],
    'radial'
  )
  return {
    width,
    height,
    selection,
    layers: [
      { name: '01 Sentinels', rgba: guard },
      { name: '02 Ring', rgba: ring },
      { name: '03 Clipped wash', rgba: wash, clip: true },
      { name: '04 Masked light', rgba: light, mask },
    ],
  }
}
