import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { compileStudy } from '../scripts/build-live.mjs'
import { auditLive, reviewHTML } from '../scripts/audit-live.mjs'
import { castShadowPlane } from '../core/drawing/shadow.mjs'
import { verifyMaterialCrop } from '../core/drawing/material-check.mjs'

const shadow = {
  width: 5,
  height: 1,
  caster: Uint8Array.of(255, 255, 255, 255, 255),
  receiver: Uint8Array.of(255, 255, 0, 128, 255),
  offset: [1, 0],
  from: [1, 0],
  to: [4, 0],
  radii: [0, 0],
  opacity: [240, 60],
  rgb: [31, 24, 40],
}
const alphas = (plane) => Array.from(plane.filter((_, i) => i % 4 === 3))
test('offset, exposure and receiver coverage multiply at pixel centers without wrapping', () => {
  const rgba = castShadowPlane(shadow)
  assert.deepEqual(alphas(rgba), [0, 210, 0, 45, 60])
  assert.deepEqual(Array.from(rgba.slice(4, 12)), [31, 24, 40, 210, 0, 0, 0, 0])
  assert.deepEqual(castShadowPlane(shadow), rgba)
  assert.deepEqual(alphas(castShadowPlane({ ...shadow, offset: [-1, 0] })), [240, 210, 0, 45, 0])
})
test('a directional penumbra blurs only the far edge and respects holes after the blur', () => {
  const mask = new Uint8Array(17 * 9)
  mask[4 * 17 + 8] = 255
  const spec = {
    ...shadow,
    width: 17,
    height: 9,
    caster: mask,
    receiver: new Uint8Array(17 * 9).fill(255),
    offset: [0, 0],
    opacity: [255, 255],
    from: [8, 4],
    to: [9, 4],
    radii: [0, 1],
  }
  const at = 4 * 17 + 8
  const a = alphas(castShadowPlane(spec))
  assert.equal(a[at - 1], 0)
  assert.ok(a[at] > 127 && a[at] < 255 && a[at + 1] > a[at + 2] && a[at + 2] > 0)
  assert.equal(a[at + 4], 0)
  spec.receiver[at + 1] = 0
  a[at + 1] = 0
  assert.deepEqual(alphas(castShadowPlane(spec)), a)
})
test('shadow masks, blur and direction are bounded before allocation', () => {
  for (const patch of [
    { width: 2049 },
    { height: 0 },
    { caster: new Uint8Array(4) },
    { receiver: [] },
    { offset: [0, 0.1] },
    { from: shadow.to },
    { radii: [2, 1] },
    { radii: [0, 97] },
    { opacity: [256, 1] },
    { rgb: [0, 1] },
  ])
    assert.throws(() => castShadowPlane({ ...shadow, ...patch }), /INVALID_SHADOW/)
})
function study(n, groups) {
  const rgba = new Uint8Array(64 * 64 * 4)
  rgba[3] = 255
  return compileStudy({
    title: 'Cloth',
    width: 64,
    height: 64,
    layers: Array.from({ length: n }, (_, i) => ({ name: 'plate ' + i, rgba })),
    groups,
  }).study
}
test('group plans cover all layers exactly once and keep the flat recipe limit', () => {
  assert.equal(study(40).groups, undefined)
  assert.throws(() => study(41))
  const hidden = { name: 'Sketch', hidden: true, count: 1 }
  const paint = { name: 'Paint', count: 63, compare: true }
  const packed = study(64, [hidden, paint])
  assert.equal(packed.groups[0].compare, false)
  assert.equal(packed.groups[1].hidden, false)
  assert.throws(() => study(65, [hidden, { ...paint, count: 64 }]))
  for (const groups of [
    [paint],
    [hidden, paint, hidden],
    [hidden, { ...paint, name: ' Sketch ' }],
    [{ ...hidden, compare: true }, paint],
    [hidden, { ...paint, hidden: true, compare: false }],
  ])
    assert.throws(() => study(64, groups))
  const plan = (n) => Array.from({ length: n }, (_, i) => ({ name: 'Group ' + i, count: 1, compare: i < 9 }))
  assert.equal(study(8, plan(8)).groups.length, 8)
  assert.throws(() => study(9, plan(9)))
  assert.throws(() =>
    study(
      17,
      plan(17).map((g) => ({ ...g, compare: false }))
    )
  )
})

const script = await readFile('apps/live/groups.js', 'utf8')
const bounds = { left: 0, top: 0, right: 3, bottom: 1 }
const baseline = new Uint8Array(9)
const noop = () => {}
function host(overrides = {}) {
  const api = runInNewContext(
    script + ';({groupLayout,arrangeGroups,checkGroups,compareMaterial,reviewGroup})',
    {
      Uint8Array,
      check: (ok) => assert.ok(ok),
      require: (name) => {
        assert.equal(name, 'photoshop')
        return { imaging: { getPixels: overrides.read } }
      },
      liveFrame: overrides.frame || (async (_, guard) => guard()),
    }
  )
  const layers = ['A', 'B', 'C'].map((name, i) => ({ id: i + 2, name, visible: true, bounds }))
  const doc = {
    id: 17,
    width: 3,
    height: 1,
    layers: [...layers].reverse().concat({ id: 1, isBackgroundLayer: true }),
    get activeLayers() {
      return [this.layers[0]]
    },
    async createLayerGroup({ name, fromLayers }) {
      const group = { name, id: name === 'Sketch' ? 5 : 6, layers: fromLayers, visible: true }
      this.layers.splice(this.layers.indexOf(fromLayers[0]), fromLayers.length, group)
      return group
    },
  }
  const ids = doc.layers.map((l) => l.id)
  const groups = api.groupLayout(
    {
      layers,
      groups: [
        { name: 'Sketch', count: 1, hidden: true },
        { name: 'Satin', count: 2, compare: true },
      ],
    },
    ids
  )
  return { ...api, doc, groups, ids }
}
test('native group order excludes background and catches swapped, renamed or unexpectedly visible layers', async () => {
  const { doc, groups, ids, arrangeGroups, checkGroups } = host()
  const roots = await arrangeGroups(doc, groups, ids, noop)
  assert.deepEqual([...roots], [6, 5, 1])
  assert.deepEqual(
    Array.from(doc.layers[0].layers, (l) => l.id),
    [4, 3]
  )
  assert.equal(doc.layers[1].visible, false)
  doc.layers[0].layers.reverse()
  assert.throws(() => checkGroups(doc, groups, 1))
  doc.layers[0].layers.reverse()
  doc.layers[1].visible = true
  assert.throws(() => checkGroups(doc, groups, 1))
  const other = host()
  other.doc.layers[1].name = 'stale'
  await assert.rejects(other.arrangeGroups(other.doc, other.groups, other.ids, noop))
})
test('host crop detects bounding box spill and offline review catches a transparent hole inside the box', () => {
  const { compareMaterial } = host()
  const items = [{ bounds }]
  const off = Uint8Array.of(43, 0, 0, 0, 0, 0, 0, 35, 0)
  const p = compareMaterial(baseline, off, 3, 1, items)
  const image = { width: 3, height: 1, data: Uint8Array.of(0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255) }
  const child = {
    ...bounds,
    blendMode: 'normal',
    imageData: { ...image, data: Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 255) },
  }
  const verify = (proof, crop = proof.crop) => verifyMaterialCrop(image, [child], proof, crop)
  assert.equal(verify(p).changed, 2)
  assert.equal(p.peak, 43)
  assert.equal(verify(compareMaterial(baseline, baseline, 3, 1, items)).changed, 0)
  for (const patch of [
    { peak: 42 },
    { changed: 1 },
    { bounds: { ...bounds, top: -1 } },
    { crop: off.slice(1) },
  ])
    assert.throws(() => verify({ ...p, ...patch }), /INVALID_MATERIAL_EVIDENCE/)
  assert.throws(() => compareMaterial(baseline, off, 3, 1, [{ bounds: { ...bounds, right: 2 } }]), /超出/)
  off[4] = 1
  assert.throws(() => verify(compareMaterial(baseline, off, 3, 1, items)), /MATERIAL_SPILL at 1,0/)
})
test('the RGB capture is tightly cropped even across multiple rows', () => {
  const { compareMaterial } = host()
  const after = new Uint8Array(18)
  after[3] = 40
  after[14] = 2
  const p = compareMaterial(new Uint8Array(18), after, 3, 2, [
    { bounds: { left: 1, top: 0, right: 2, bottom: 2 } },
  ])
  assert.deepEqual([...p.crop], [40, 0, 0, 0, 0, 2])
  assert.equal(p.bounds.left, 1)
  assert.equal(p.bounds.right, 2)
})
for (const mode of ['success', 'cancel', 'read failure', 'pixel drift', 'wrong profile']) {
  test('a material comparison rolls back visibility and releases captures on ' + mode, async () => {
    const actions = []
    let disposed = 0
    const { doc, groups, ids, arrangeGroups, reviewGroup } = host({
      frame: async () => {
        if (mode === 'cancel') throw Error(mode)
      },
      read: async ({ documentID }) => {
        assert.equal(documentID, doc.id)
        const hidden = !doc.layers[0].visible
        actions.push(hidden ? 'off' : 'restored')
        return {
          level: 0,
          sourceBounds: bounds,
          imageData: {
            width: 3,
            height: 1,
            components: 3,
            colorProfile: mode === 'wrong profile' ? 'other' : 'sRGB IEC61966-2.1',
            async getData() {
              if (mode === 'read failure') throw Error(mode)
              const pixels = baseline.slice()
              if (hidden || mode === 'pixel drift') pixels[3] = 7
              return pixels
            },
            dispose() {
              disposed++
            },
          },
        }
      },
    })
    await arrangeGroups(doc, groups, ids, noop)
    const ctx = {
      hostControl: {
        async suspendHistory() {
          return 7
        },
        async resumeHistory(id, commit) {
          assert.equal(id, 7)
          assert.equal(commit, false)
          actions.push('rollback')
          doc.layers[0].visible = true
        },
      },
    }
    const run = reviewGroup(doc, ctx, groups[1], groups, 1, noop, baseline, 0)
    if (mode === 'success') assert.equal((await run).changed, 1)
    else
      await assert.rejects(
        run,
        mode === 'pixel drift'
          ? /未恢复/
          : mode === 'wrong profile'
            ? assert.AssertionError
            : new RegExp(mode)
      )
    assert.ok(doc.layers[0].visible)
    const reread = mode === 'success' || mode === 'pixel drift'
    assert.deepEqual(
      actions,
      reread ? ['off', 'rollback', 'restored'] : mode === 'cancel' ? ['rollback'] : ['off', 'rollback']
    )
    assert.equal(disposed, actions.length - 1)
  })
}
test('review rejects non-local labels and embeds captions as data', async () => {
  await assert.rejects(auditLive('../archive', 'Atelier-1234567890123'))
  await assert.rejects(auditLive('waves', '../other'))
  const name = '</script><b>Caption $&</b>'
  const html = await reviewHTML({
    title: name,
    audit: {
      width: 3,
      height: 1,
      groups: [{}],
      paths: 0,
      comparisons: [{ name, changed: 1, bounds, peak: 1 }],
    },
    preview: Buffer.of(1),
    images: [Buffer.of(2)],
  })
  assert.ok(!html.includes(name) && !html.includes('__REPORT__'))
  assert.ok(html.includes('\\u003c/script>'))
  assert.ok(html.includes('Caption $&'))
})
