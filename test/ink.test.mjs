import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { runInNewContext } from 'node:vm'
import { createHash } from 'node:crypto'
import { inkEngine, tiledInk } from '../core/drawing/ink.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { labHTML } from '../scripts/ink-lab.mjs'
import { inkCase } from '../scripts/ink-case.mjs'
import { replayArchive } from '../scripts/replay-ink.mjs'

const sha = (data) => createHash('sha256').update(data).digest('hex')
const { layers, ...dimensions } = inkCase()
const ink = {
  ...layers[1].ink,
  colors: [
    [0, 223, 87, 32],
    [1, 223, 87, 32],
  ],
  aspect: 1,
  hardness: 1,
  spacing: 1,
  flow: [
    [0, 0.25],
    [1, 0.25],
  ],
  opacity: 0.6,
}
const line = [
  [15.5, 20.5],
  [115.5, 20.5],
]
const box = { left: 8, top: 12, right: 128, bottom: 40 }
const widths = [
  [0, 6],
  [1, 6],
]
const engine = (patch = {}, path = line) => inkEngine(path, widths, { ...ink, ...patch }, box)
const pixel = (data, x, y = 20) =>
  Array.from(data.slice((x - 8 + (y - 12) * 120) * 4, (x - 7 + (y - 12) * 120) * 4))
const rgba = (options, path) => engine(options, path).pen().advance(1)
test('seven centred impressions obey source-over, while stroke opacity caps buildup', () => {
  const once = rgba()
  const expected = 0.6 * (1 - 0.75 ** 5 * (1 - 0.25 * 0.5) ** 2)
  assert.deepEqual(pixel(once, 48), [223, 87, 32, Math.round(255 * expected)])
  const reverse = rgba({}, [line[0], line[1], line[0]])
  assert.ok(pixel(reverse, 48)[3] > pixel(once, 48)[3])
  assert.ok(pixel(reverse, 48)[3] <= 153)
  assert.deepEqual(pixel(once, 48, 24), [0, 0, 0, 0])
  // At the antialiased edge the two diagonal neighbours still contribute.
  const k = 3.5 - Math.sqrt(10)
  const edge = 1 - (1 - 0.25 * 0.5) * (1 - 0.25 * k * k * (3 - 2 * k)) ** 2
  assert.deepEqual(pixel(once, 48, 23), [223, 87, 32, Math.round(153 * edge)])
  assert.ok(pixel(rgba({ hardness: 0 }), 48, 22)[3] < pixel(once, 48, 22)[3])
})

test('distance controls pigment and flow, independent of segmentation or repeated points', () => {
  const opts = {
    colors: [
      [0, 255, 0, 0],
      [0.5, 0, 255, 0],
      [1, 0, 0, 255],
    ],
    flow: [
      [0, 0.01],
      [0.5, 0.9],
      [1, 0.03],
    ],
  }
  const a = rgba(opts)
  assert.deepEqual(a, rgba(opts, [line[0], [16.5, 20.5], [16.5, 20.5], [95.5, 20.5], line[1]]))
  assert.ok(pixel(a, 16)[0] > 230 && pixel(a, 65)[1] > 230 && pixel(a, 114)[2] > 230)
  assert.ok(pixel(a, 65)[3] > pixel(a, 114)[3])
  assert.deepEqual(pixel(rgba({ aspect: 0.35 }), 12), [0, 0, 0, 0])
  assert.ok(pixel(a, 13)[3] > 0)
})

test('partial Live frames are monotone and independent of speed, replay and tile extent', () => {
  const { study } = compileStudy({ layers, ...dimensions })
  const m = study.layers[2],
    b = m.bounds
  const line = pathGeometry().flatten([m.part], 1 / 16)[0]
  const e = inkEngine(line, m.widths, m.ink, b)
  const all = e.pen().advance(1)
  // PS 25.9 calibration, canonical straight RGBA including fully transparent pixels.
  assert.equal(sha(all), '87ef84bb17e1fa4d724680a382b0002eb3b9a4cebdf3046375685c108f58bcfb')
  for (const side of [32, 73, 113, 127, 128, 256, 1024]) assert.deepEqual(tiledInk(e, side), all)
  for (const frames of [8, 24]) {
    const pen = e.pen()
    let last = pen.advance(0).slice()
    for (let k = 1; k <= frames; k++) {
      const current = pen.advance(k / frames)
      for (let j = 3; j < current.length; j += 4) assert.ok(current[j] >= last[j])
      last = current.slice()
      assert.deepEqual(pen.advance(k / frames), last)
    }
    assert.deepEqual(last, all)
    assert.throws(() => pen.advance(0.99))
  }
  assert.throws(() => e.pen({ ...b, left: b.left - 1 }))
  assert.throws(() => e.tiles(0, () => {}))
  const embedded = runInNewContext('(' + inkEngine.toString() + ')')
  assert.equal(sha(embedded(line, m.widths, m.ink, b).pen().advance(1)), sha(all))
})

test('grain is fixed to document coordinates and never multiplies the colour of transparent edges', () => {
  const a = rgba({ grain: 0.85 }),
    b = rgba({ grain: 0.85, seed: 22 })
  let changed = 0
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] !== b[i + 3]) changed++
    if (a[i + 3]) assert.deepEqual([...a.slice(i, i + 3)], [223, 87, 32])
    else assert.equal(a[i] + a[i + 1] + a[i + 2], 0)
  }
  assert.ok(changed > 400)
  assert.deepEqual(rgba({ seed: 33 }), rgba())
  assert.deepEqual(rgba({ grain: 0.85 }), a)
})

test('tiles see stamps on both sides of a boundary and a clipped pen is an exact global crop', () => {
  const path = [
    [8.25, 13.7],
    [96, 18.1],
    [28.2, 27.3],
    [110, 16],
    [64, 38],
    [72, 16],
  ]
  const p = engine({ grain: 0.48, spacing: 0.42, aspect: 0.47 }, path)
  const full = p.pen().advance(1)
  const b = { left: 32, top: 18, right: 65, bottom: 25 }
  const crop = p.pen(b).advance(1)
  for (let y = b.top; y < b.bottom; y++)
    for (let x = b.left; x < b.right; x++) {
      const j = 4 * ((y - b.top) * 33 + x - b.left)
      assert.deepEqual([...crop.slice(j, j + 4)], pixel(full, x, y))
    }
  assert.deepEqual(tiledInk(p, 32), full)
})

test('archive replays original paths and rejects version, ID, colour or digest changes', () => {
  const { study } = compileStudy({ layers, ...dimensions })
  const archive = {
    version: 1,
    psd: sha('test'),
    width: 1024,
    height: 768,
    layers: study.layers.slice(1).map((m, i) => ({
      group: study.groups[i + 1].name,
      layerId: i + 3,
      source: layers[i + 1],
      sha256: m.digest,
    })),
  }
  const replay = (a) => replayArchive(JSON.parse(JSON.stringify(a)), 79)
  assert.deepEqual(
    replay(archive).map((r) => r.id),
    ['wash', 'tint']
  )
  for (const change of [
    (s) => s.version++,
    (s) => (s.layers[1].source.ink.renderer = 'ink-v2'),
    (s) => (s.layers[1].source.ink.id = 'wash'),
    (s) => s.layers[0].source.ink.colors[0][1]++,
    (s) => (s.layers[1].sha256 = sha('other')),
  ]) {
    const copy = structuredClone(archive)
    change(copy)
    assert.throws(() => replay(copy))
  }
})
test('strict profiles and work bounds reject unsupported, excessive and invisible inputs', () => {
  for (const data of [
    { grain: NaN },
    { renderer: 'future' },
    { blend: 'overlay' },
    { seed: -1 },
    { seed: 2 ** 32 },
    { opacity: 2 },
    { id: '../test' },
    { aspect: 0 },
    { spacing: 0 },
    {
      colors: [
        [0, 0, 1, 0],
        [1, 2, 3, 256],
      ],
    },
    {
      flow: [
        [0, 0.5],
        [0.5, 1],
        [0.5, 1],
        [1, 0.9],
      ],
    },
    {
      flow: [
        [0, 0],
        [1, 0],
      ],
    },
    {
      flow: [
        [0, 1],
        [0.9, 1],
      ],
    },
  ])
    assert.throws(() => engine(data))
  assert.throws(() =>
    engine({}, [
      [0, 0],
      [0, 0],
    ])
  )
  assert.throws(() =>
    inkEngine(
      [
        [0, 0],
        [2048, 0],
        [0, 0],
      ],
      [
        [0, 48],
        [1, 48],
      ],
      { ...ink, spacing: 0.25 },
      box
    )
  )
  assert.throws(() => inkEngine(line, widths, ink, { ...box, bottom: 2050 }))
  const dup = structuredClone(layers)
  dup[2].ink.id = dup[1].ink.id
  assert.throws(() => compileStudy({ layers: dup, ...dimensions }))
  const hidden = structuredClone(layers)
  hidden[2].ink.opacity = 1e-8
  assert.throws(() => compileStudy({ layers: hidden, ...dimensions }))
})
test('offline lab verifies input and treats names as data, including script closing tags', async () => {
  const source = structuredClone(layers[1])
  source.name = '</script><script>throw 12</script>'
  const { study } = compileStudy({ title: 'Lab', width: 1024, height: 768, layers: [source] })
  const m = study.layers[0]
  const archive = {
    version: 1,
    width: 1024,
    height: 768,
    psd: sha('test'),
    layers: [{ layerId: 4, group: null, source, sha256: m.digest }],
  }
  const page = await labHTML(archive)
  assert.equal(page.match(/<\/script>/g).length, 1)
  assert.ok(
    page.includes('function inkEngine(') && page.includes('\\u003c/script>') && !page.includes('/*study*/')
  )
  new Function(page.split('<script>')[1].split('</script>')[0])
  source.ink.colors[0][2]++
  source.part.points[0].anchor[0]++
  assert.notEqual(m.ink.colors[0][2], source.ink.colors[0][2])
  assert.notEqual(m.input.points[0].anchor[0], source.part.points[0].anchor[0])
  await assert.rejects(() => labHTML(archive))
})
