// Matched width profiles. Only the final interval is revised. Translate
// the comparison by an integer offset so both versions fit the same PSD.
import { corner } from './path-case.mjs'
const line = (...pairs) => ({ closed: false, points: pairs.map((p) => corner(...p)) })
const curve = (a, b, c, d) => ({
  closed: false,
  points: [
    { kind: 'smooth', anchor: a, incoming: a, outgoing: b },
    { kind: 'smooth', anchor: d, incoming: c, outgoing: d },
  ],
})
const colors = [
  [37, 49, 79],
  [5, 126, 136],
  [180, 71, 49],
]
const make = (name, center, widths, caps, color = 0) => [
  { op: 'layer.create', name: 'Q05 ' + name, position: 'top' },
  { op: 'path.stroke', target: 'created', keep: true, center, widths, caps, rgb: colors[color] },
]
export function editTail(ops, dy = 0) {
  const [layer, stroke] = structuredClone(ops)
  layer.name = 'Q05 02 revised'
  const at = (p) => [p[0], p[1] + dy]
  stroke.center.points = stroke.center.points.map((p) => ({
    ...p,
    anchor: at(p.anchor),
    incoming: at(p.incoming),
    outgoing: at(p.outgoing),
  }))
  stroke.widths.splice(-1, 1, [0.84, 6], [0.93, 2], [1, 0])
  return [layer, stroke]
}
export function outlineCases() {
  const main = make(
    '01 original',
    curve([108, 201], [300, 4], [690, 337], [916, 104]),
    [
      [0, 0],
      [0.18, 14],
      [0.44, 32],
      [0.7, 22],
      [1, 0],
    ],
    ['tip', 'tip']
  )
  return [
    main,
    editTail(main, 192),
    make(
      '03 eyelash',
      curve([122, 602], [145, 601], [165, 581], [170, 553]),
      [
        [0, 7],
        [0.35, 10],
        [1, 0],
      ],
      ['round', 'tip'],
      1
    ),
    make(
      '04 turn',
      line([280, 627], [394, 507], [356, 621], [505, 532]),
      [
        [0, 10],
        [0.48, 24],
        [1, 12],
      ],
      ['round', 'flat'],
      2
    ),
    make(
      '05 return',
      line([636, 566], [896, 566], [732, 566]),
      [
        [0, 12],
        [1, 12],
      ],
      ['flat', 'round'],
      1
    ),
    make(
      '06 crossing',
      line([112, 913], [353, 741], [112, 741], [353, 913]),
      [
        [0, 16],
        [1, 16],
      ],
      ['round', 'round']
    ),
    make(
      '07 ring',
      { ...line([449, 737], [605, 737], [605, 909], [449, 909]), closed: true },
      [
        [0, 16],
        [0.5, 28],
        [1, 16],
      ],
      [],
      1
    ),
    make(
      '08 short',
      line([723, 832], [723, 832], [739, 832]),
      [
        [0, 14],
        [1, 14],
      ],
      ['round', 'round'],
      2
    ),
  ]
}
