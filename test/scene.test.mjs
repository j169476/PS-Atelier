import test from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { sha } from '../adapters/edition.mjs'
import { leafSpray, woodFibres, perspectiveStrip } from '../core/drawing/landscape.mjs'
import { checkScene, verifyScene, composeScene } from '../core/drawing/scene-check.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { sceneCase } from '../scripts/scene-case.mjs'
import { sceneDeck, sceneGallery } from '../scripts/scene-review.mjs'

test('strip interpolates in depth and rejects degenerate geometry', () => {
  const setup = { vanishing: [40, 10], left: [0, 100], right: [80, 100], ratio: 0.5 }
  const map = perspectiveStrip(setup)
  assert.deepEqual(map(0, 0), setup.left)
  assert.deepEqual(map(1, 1), [60, 55])
  assert.deepEqual(map(0.5, 0.5), [40, 70])
  assert.throws(() => map(-1, 0))
  for (const ratio of [NaN, 0, 1, 2]) assert.throws(() => perspectiveStrip({ ...setup, ratio }))
  assert.throws(() => perspectiveStrip({ ...setup, vanishing: [-10, 100] }))
})

test('per-object grain and leaf streams remain stable under unrelated edits', () => {
  const spec = { work: 'Test', key: 'A', center: [32, 40], radii: [18, 20], size: 8, count: 12 }
  const leaves = leafSpray(spec)
  const grain = { work: 'Test', key: 'Desk', count: 21, knots: [[0.4, 0.5]] }
  const boards = woodFibres(grain)
  assert.notDeepEqual(leafSpray({ ...spec, key: 'B' }), leaves)
  assert.deepEqual(leafSpray({ ...spec, count: 45 }).slice(0, 12), leaves)
  assert.deepEqual(woodFibres({ ...grain, count: 43 }).slice(0, 21), boards)
  assert.notDeepEqual(woodFibres({ ...grain, knots: [] }), boards)
  assert.ok(boards.every(({ points }) => points.flat().every((n) => n >= 0 && n <= 1)))
  assert.throws(() => woodFibres({ ...grain, knots: [[1, -1]] }))
  assert.throws(() => leafSpray({ ...spec, count: 4097 }))
})

// Encode the intended stack by hand. Neither sceneViews nor the cropped
// readback is used to choose inputs for this reference composite.
function sample(mode = 'woods') {
  const spec = sceneCase(mode)
  const { study, planes } = compileStudy(spec)
  const { width, height, groups, layers } = study
  let offset = 0
  for (const g of groups) {
    g.children = Array.from({ length: g.count }, () => {
      const k = offset++,
        {
          name,
          bounds: { left, right, top, bottom },
        } = layers[k]
      return {
        name,
        left,
        top,
        imageData: { width: right - left, height: bottom - top, data: planes.get(k) },
      }
    })
  }
  const woods = mode === 'woods'
  const frames = Array.from({ length: woods ? 8 : 4 }, (_, i) => {
    const selected = woods
      ? [0, ...(i & 2 ? [1] : []), i & 1 ? 2 : 3, 4, i & 4 ? 5 : 6]
      : [0, ...(i & 1 ? [1, 2] : [3, 4]), 5, i & 2 ? 6 : 7]
    const out = composeScene(
      width,
      height,
      selected.map((k) => spec.layers[k].rgba)
    )
    return Buffer.from(out.filter((_, j) => j % 4 !== 3))
  })
  return { ...study, frames }
}

test('every light, local branch and focus combination matches the independent stack', () => {
  const s = sample()
  const views = checkScene(s)
  assert.deepEqual(views[2], { name: 'W · Leaves · Soft', hide: [], show: ['Sprig'] })
  const { stats, pairs } = verifyScene(s)
  assert.equal(pairs.length, 12)
  assert.equal(stats.length, 8)
  assert.ok(stats.every((v) => v.peakError === 0))
  const branch = pairs.filter((p) => p.kind === 'cluster')
  assert.equal(branch.length, 4)
  assert.ok(branch.every((p) => p.changed === branch[0].changed && p.bounds.right <= 71))
  assert.throws(() => verifyScene({ ...s, frames: s.frames.slice(1) }), /LIGHT_EVIDENCE/)
  const wrong = s.frames.slice()
  ;[wrong[4], wrong[5]] = [wrong[5], wrong[4]]
  assert.throws(() => verifyScene({ ...s, frames: wrong }), /LIGHT_/)
  s.frames[0][0] ^= 1
  assert.throws(() => verifyScene(s), /LIGHT_/)
})

test('water replays both source positions excluding the front post and sharp subject', () => {
  const s = sample('water')
  const { stats, pairs } = verifyScene(s)
  assert.equal(stats.length, 4)
  assert.equal(pairs.length, 4)
  for (const { kind, bounds, a, b } of pairs)
    if (kind === 'ripple') {
      assert.ok(bounds.top >= s.scene.water.line)
      // Row 82 is already touched by the soft foreground. Sample the bare post.
      const i = 3 * (s.width * 79 + 113)
      assert.deepEqual(s.frames[a].subarray(i, i + 3), Buffer.from([77, 29, 33]))
      assert.deepEqual(s.frames[a].subarray(i, i + 3), s.frames[b].subarray(i, i + 3))
    }
  s.scene.water.sources[1].x += 5
  assert.throws(() => verifyScene(s), /SCENE_REPLAY/)
  s.scene.water.sources[1].x -= 5
  s.scene.blur++
  assert.throws(() => verifyScene(s), /SCENE_REPLAY/)
})

test('scope and group exclusivity enforced before packaging and after capture', () => {
  for (const change of [
    (s) => (s.scene.edits[1].region.right = 20),
    (s) => (s.scene.edits[1].alt = 'East'),
    (s) => (s.scene.edits[1].kind = 'light'),
    (s) => (s.scene.edits[0].labels = ['same', 'same']),
    (s) => (s.groups[3].hidden = true),
    (s) => (s.groups[0].compare = true),
    (s) => (s.lighting = { left: 'West', right: 'East', dark: 'Post' }),
    (s) => delete s.scene.blur,
    (s) => (s.scene.edits[0].region.top = -1),
  ]) {
    const spec = sceneCase()
    change(spec)
    assert.throws(() => compileStudy(spec))
  }
  const spec = sceneCase('water')
  spec.scene.water.sources[1] = spec.scene.water.sources[0]
  assert.throws(() => compileStudy(spec), /INVALID_SCENE/)
  const s = sample()
  s.scene.edits[1].region.right = 20
  assert.throws(() => verifyScene(s), /SCENE_SPILL/)
})

test('gallery measures exact binary deltas, checks receipts and escapes captions', async () => {
  const s = sample('water')
  const { stats, pairs } = verifyScene(s)
  const views = stats.map((v, i) => ({ ...v, sha256: sha(s.frames[i]) }))
  const files = views.map(({ name }, i) => {
    const bytes = PNG.sync.write(
      { width: s.width, height: s.height, data: s.frames[i] },
      { inputColorType: 2, colorType: 2, inputHasAlpha: false }
    )
    return { name, bytes, sha256: sha(bytes) }
  })
  const data = { title: '</script><img src=x>', audit: { ...s, views, pairs }, captures: s.frames }
  const deck = sceneDeck(data, files)
  const { data: mask } = PNG.sync.read(Buffer.from(deck.comparisons[0].mask.split(',')[1], 'base64'))
  assert.equal(mask.filter((n, i) => i % 4 === 3 && n).length, pairs[0].changed)
  const html = await sceneGallery([deck])
  assert.ok(!html.includes(data.title) && !html.includes('__DECKS__'))
  assert.match(html, /data:image\/png;base64,/)
  pairs[0].changed++
  assert.throws(() => sceneDeck(data, files))
  pairs[0].changed--
  files[0].bytes[5] ^= 255
  assert.throws(() => sceneDeck(data, files))
})
