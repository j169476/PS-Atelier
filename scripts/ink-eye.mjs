// An overlapping line study for mixed path.fill / path.stroke sessions.
const ink = [22, 29, 55],
  sea = [9, 108, 128],
  mint = [39, 202, 188],
  gold = [215, 137, 56]
const scale = (p) => p.map((n) => 512 + (n - 512) * 0.9)
const pt = (x, y, incoming = [x, y], outgoing = [x, y]) => ({
  kind: 'corner',
  anchor: scale([x, y]),
  incoming: scale(incoming),
  outgoing: scale(outgoing),
})
const smooth = (...args) => ({ ...pt(...args), kind: 'smooth' })
const shape = (...points) => ({ closed: true, points })
function sparkle(x, y, r) {
  return shape(pt(x, y - r), pt(x + r * 0.65, y), pt(x, y + r), pt(x - r * 0.65, y))
}
function spot(x, y, r) {
  const h = r * 0.5523
  return shape(
    smooth(x - r, y, [x - r, y + h], [x - r, y - h]),
    smooth(x, y - r, [x - h, y - r], [x + h, y - r]),
    smooth(x + r, y, [x + r, y - h], [x + r, y + h]),
    smooth(x, y + r, [x + h, y + r], [x - h, y + r])
  )
}
const layer = (name) => ({ op: 'layer.create', name, position: 'top' })
const fill = (name, rgb, ...subpaths) => [
  layer(name),
  { op: 'path.fill', target: 'created', keep: true, rgb, matrix: [1, 0, 0, 1, 0, 0], subpaths },
]
const line = (name, rgb, widths, ...points) => [
  layer(name),
  {
    op: 'path.stroke',
    target: 'created',
    keep: true,
    rgb,
    center: { closed: false, points },
    caps: ['tip', 'tip'],
    widths,
  },
]
export const inkEye = () => [
  fill(
    '01 Deep jade',
    sea,
    shape(
      smooth(387, 455, [361, 543], [393.5, 433]),
      smooth(500, 425, [451, 425], [545, 425]),
      smooth(606, 432, [601, 417], [646, 552]),
      smooth(499, 625, [590, 625], [419, 625])
    )
  ),
  fill(
    '02 Lagoon',
    mint,
    shape(
      pt(391, 510),
      smooth(497, 574, [427, 574], [576, 574]),
      pt(610, 480),
      smooth(583, 570, [616, 526], [559, 602]),
      smooth(502, 613, [535, 613], [472, 613]),
      smooth(425, 580, [449, 604], [404, 559])
    )
  ),
  line(
    '03 Pupil',
    ink,
    [
      [0, 0],
      [0.26, 35],
      [0.47, 47],
      [0.67, 38],
      [1, 0],
    ],
    pt(487, 418, undefined, [486, 490]),
    pt(511, 605, [500, 551])
  ),
  line(
    '04 Lower lash',
    ink,
    [
      [0, 0],
      [0.22, 4],
      [0.42, 9],
      [0.56, 5],
      [0.81, 14],
      [1, 0],
    ],
    pt(212, 597, undefined, [412, 676]),
    pt(761, 465, [619, 672])
  ),
  line(
    '05 Wing',
    ink,
    [
      [0, 0],
      [0.22, 18],
      [0.44, 37],
      [0.71, 49],
      [0.83, 35],
      [1, 0],
    ],
    pt(174, 590, undefined, [279, 482]),
    pt(490, 425, [390, 425], [660, 425]),
    pt(855, 362, [728, 483])
  ),
  line(
    '06 Flick',
    ink,
    [
      [0, 0],
      [0.36, 27],
      [0.62, 16],
      [1, 0],
    ],
    pt(611, 431, undefined, [715, 441]),
    pt(789, 332, [746, 405])
  ),
  line(
    '07 Crest',
    gold,
    [
      [0, 0],
      [0.36, 9],
      [0.61, 20],
      [0.78, 14],
      [1, 0],
    ],
    pt(230, 458, undefined, [484, 264]),
    pt(742, 306, [536, 462])
  ),
  fill(
    '08 Catchlights',
    [255, 255, 255],
    spot(448, 476, 27),
    spot(485, 503, 8),
    sparkle(566, 539, 15),
    spot(549, 558, 4),
    spot(440, 573, 5)
  ),
]
