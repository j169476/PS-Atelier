import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { overPlane, blurPlane, displacePlane, pendantField } from '../core/drawing/optics.mjs'
import { waterKernel } from '../core/drawing/water.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'
import { opticsCase } from '../scripts/optics-case.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { setting, waterCase } from '../scripts/water-case.mjs'
import { verifyWaterPair, waterPlate } from '../scripts/audit-water.mjs'
import { waterHTML } from '../scripts/water-view.mjs'
import { writeWaterSequence } from '../scripts/water-sequence.mjs'

const hash = (data) => createHash('sha256').update(data).digest('hex')
test('unmatted source-over ignores invisible RGB and retains translucent edges', () => {
  const back = Uint8Array.of(255, 255, 255, 0, 10, 30, 50, 128, 36, 36, 36, 0)
  const front = Uint8Array.of(13, 80, 53, 41, 110, 130, 150, 128, 232, 232, 232, 0)
  const out = overPlane({ width: 3, height: 1, back, front })
  assert.deepEqual([...out], [13, 80, 53, 41, 77, 97, 117, 192, 0, 0, 0, 0])
  assert.equal(back[0], 255)
})
test('three-pass blur is zero padded and independent of the two mattes', () => {
  const width = 17,
    height = 13,
    centre = 4 * (width * 6 + 8)
  const run = (grey) => {
    const data = new Uint8Array(width * height * 4).fill(grey)
    for (let i = 3; i < data.length; i += 4) data[i] = 0
    data.set([208, 79, 157, 255], centre)
    const result = blurPlane({ width, height, data, radius: 1 })
    assert.equal(data[centre + 3], 255)
    return result
  }
  const actual = run(36)
  assert.deepEqual(actual, run(232))
  const taps = [1, 3, 6, 7, 6, 3, 1]
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const a = Math.round((255 * (taps[x - 5] ?? 0) * (taps[y - 3] ?? 0)) / 729)
      const p = 4 * (y * width + x)
      assert.deepEqual([...actual.subarray(p, p + 4)], a ? [208, 79, 157, a] : [0, 0, 0, 0])
    }
  const input = { width: 1, height: 1, data: Uint8Array.of(9, 73, 124, 255) }
  assert.deepEqual(blurPlane({ ...input, radius: 0 }), input.data)
  assert.equal(blurPlane({ ...input, radius: 1 })[3], 0)
  for (const radius of [-1, 65, 1.2, NaN])
    assert.throws(() => blurPlane({ ...input, radius }), /INVALID_OPTICS/)
})
test('displacement filters neighbouring alpha before the local mask and does not wrap at a row edge', () => {
  const args = {
    width: 2,
    height: 2,
    data: Uint8Array.of(80, 27, 200, 255, 255, 255, 255, 0, 0, 0, 0, 0, 80, 27, 200, 255),
    left: 0,
    top: 0,
    rows: 1,
    columns: 1,
    mask: Uint8Array.of(128),
    dx: Float32Array.of(0.5),
    dy: Float32Array.of(0.5),
  }
  const result = displacePlane(args)
  assert.deepEqual([...result.slice(0, 4)], [80, 27, 200, 64])
  assert.ok(!result.slice(4).some(Boolean))
  assert.equal(displacePlane({ ...args, left: 1, top: 1 })[15], 32)
  assert.ok(!displacePlane({ ...args, left: 1, dx: Float32Array.of(1) }).some(Boolean))
  for (const change of [
    { dx: Float32Array.of(Infinity) },
    { left: -1 },
    { top: 2 },
    { mask: new Uint8Array(2) },
    { columns: 2 },
  ])
    assert.throws(() => displacePlane({ ...args, ...change }), /INVALID_OPTICS/)
})
test('zero-power lens is local and only its samples change with refraction', () => {
  const opts = { cx: 48, cy: 48, rx: 19, ry: 26 }
  const f = pendantField({ ...opts, power: 0 }),
    g = pendantField(opts)
  assert.deepEqual(f.mask, g.mask)
  const data = Uint8Array.from({ length: 96 * 96 * 4 }, (_, i) => (i % 4 === 3 ? 255 : i % 253))
  const project = (field) => displacePlane({ width: 96, height: 96, data, ...field })
  const a = project(f),
    b = project(g)
  assert.notDeepEqual(a, b)
  for (let i = 0; i < data.length; i += 4) {
    assert.equal(a[i + 3], b[i + 3])
    assert.equal(a[i], a[i + 3] ? data[i] : 0)
  }
  for (const change of [{ rx: 0 }, { cy: -1 }, { power: 2 }, { taper: NaN }])
    assert.throws(() => pendantField({ ...opts, ...change }), /INVALID_OPTICS/)
})
test('neutral optical study keeps the two mattes and lights independent and foreground on top', () => {
  const spec = opticsCase()
  const { study } = compileStudy(spec)
  assert.equal(study.groups.length, 8)
  assert.equal(study.layers.length, 12)
  assert.equal(study.layers.at(-1).name, '近景虚化')
  const left = spec.layers.at(-2).rgba,
    right = spec.layers.at(-3).rgba
  assert.notDeepEqual(left, right)
  const fg = spec.layers.at(-1).rgba
  assert.ok(fg.some((v, i) => i % 4 === 3 && v > 0 && v < 255))
})

function small() {
  const source = Uint8Array.of(50, 10, 41, 255, 50, 220, 200, 255, 200, 10, 90, 255, 200, 92, 128, 255)
  return { source, width: 2, height: 2, rows: 2, sunX: 1 }
}
test('still water mirrors the correct row and ignores phase and centre, with a stable mask', () => {
  const args = small(),
    mask = Uint8Array.of(255, 0, 128, 255)
  const sample = waterKernel().prepare({ ...args, mask })
  mask.fill(0)
  args.source.fill(0)
  const a = sample({ x: 0, y: 1, strength: 0 })
  assert.deepEqual(a, sample({ x: 1, y: 0, strength: 0, phase: 0.63 }))
  assert.ok(!a.crests.some(Boolean))
  assert.equal(a.reflection[0], 168)
  assert.equal(a.reflection[8], 42)
  assert.equal(a.reflection[11], 59)
  assert.ok(!a.reflection.slice(4, 8).some(Boolean))
})
test('sampler rejects invalid extents, nonopaque input, malformed masks and coordinates', () => {
  const { prepare } = waterKernel()
  for (const change of [
    { height: 2047 },
    { width: 1 },
    { source: new Uint8Array(16) },
    { sunX: 2 },
    { mask: false },
    { mask: new Uint8Array(3) },
    { stretch: 0 },
  ]) {
    assert.throws(() => prepare({ ...small(), ...change }), /INVALID_WATER/)
  }
  const run = prepare(small())
  for (const change of [{ strength: 2.01 }, { phase: -0.001 }, { x: 2 }, { y: NaN }])
    assert.throws(() => run({ x: 0, y: 0, ...change }), /INVALID_WATER/)
})

function mock(east) {
  const spec = waterCase(east)
  const { study, planes } = compileStudy(spec)
  const { width, height, groups, layers: recipe } = study
  const stack = recipe.map(({ bounds: b, name }, i) => ({
    name,
    ...b,
    imageData: { width: b.right - b.left, height: b.bottom - b.top, data: planes.get(i) },
  }))
  const layers = stack.map((l) => ({ name: l.name, sha256: hash(l.imageData.data) }))
  const children = [{}, ...groups.map((g, i) => ({ ...g, children: [stack[i]] }))]
  const data = renderGuideCrop(stack, { left: 0, top: 0, right: width, bottom: height })
  return {
    audit: { width, height, groups, layers, composite: hash(data) },
    recipe,
    document: { children, imageData: { width, height, data } },
  }
}
test('a change in origin affects exactly two independently reproducible raster passes', () => {
  const a = mock(false),
    b = mock(true)
  const proof = verifyWaterPair(a, b, setting)
  assert.deepEqual(proof.changedLayers, ['倒影', '波光'])
  assert.ok(proof.occluded > 0 && proof.changed > 0 && proof.independent === 2)
  const { sample } = waterPlate(a, setting)
  assert.deepEqual(sample(setting.first), sample({ ...setting.first, phase: 1 }))
  assert.notDeepEqual(sample(setting.first), sample({ ...setting.first, phase: 0.2 }))
  assert.throws(() => verifyWaterPair(a, b, { ...setting, second: setting.first }))
  assert.throws(() => verifyWaterPair(a, b, { ...setting, second: { x: 1, y: 1 } }), /WATER_PASS/)
})
test('audit rejects hidden group changes, independent edits, spill, forged composites and wrong wave pixels', () => {
  const a = mock(false),
    b = mock(true)
  for (const mutate of [
    (s) => (s.audit.groups[2].hidden = true),
    (s) => s.recipe[0].bounds.left++,
    (s) => (s.audit.layers[3].sha256 = 'tampered'),
    (s) => (s.document.imageData.data[0] ^= 1),
    (s) => (s.document.children[2].children[0].imageData.data[4] ^= 1),
    (s) => s.document.children[2].children[0].top--,
    (s) => (s.document.imageResources = { savedPaths: [{ name: 'extra', paths: [] }] }),
  ]) {
    const altered = structuredClone(b)
    mutate(altered)
    assert.throws(() => verifyWaterPair(a, altered, setting))
  }
})
test('viewer embeds the verified pair and valid standalone JavaScript', async () => {
  const html = await waterHTML(mock(false), mock(true), setting)
  assert.doesNotMatch(html, /__DATA__|__KERNEL__|<script src/i)
  new Function(html.split('<script>')[1].split('</script>')[0])
})
test('full-canvas PNG series recomposes to all recorded RGBA hashes and never replaces a directory', async (t) => {
  const a = mock(false),
    b = mock(true)
  const root = await mkdtemp(join(tmpdir(), 'atelier-water-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'plates')
  const run = (frames) => writeWaterSequence(dir, a, b, setting, { frames })
  for (const n of [0, 2.5, 241]) await assert.rejects(run(n), assert.AssertionError)
  const { width, height, rgbaSHA256, bottomToTop } = await run(4)
  assert.equal(rgbaSHA256[0], a.audit.composite)
  assert.equal(new Set(rgbaSHA256).size, 4)
  for (let i = 0; i < 4; i++) {
    const stack = []
    for (const name of bottomToTop) {
      const imageData = PNG.sync.read(await readFile(join(dir, name.replace('%04d', '000' + (i + 1)))))
      stack.push({ left: 0, top: 0, imageData })
    }
    const pixels = renderGuideCrop(stack, { left: 0, top: 0, right: width, bottom: height })
    assert.equal(hash(pixels), rgbaSHA256[i])
  }
  await assert.rejects(run(4), { code: 'EEXIST' })
})
