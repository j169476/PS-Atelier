import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import { lightViews, highlight, oneSidedEdge, directionalRim } from '../core/drawing/light.mjs'
import { verifyLightViews } from '../core/drawing/light-check.mjs'
import { glints } from '../scripts/a2-case.mjs'
import { brooch, pendant } from '../scripts/a2-materials.mjs'
import { replayStroke } from '../scripts/replay-ink.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { lightingHTML } from '../scripts/audit-live.mjs'

test('one-sided falloff never softens the other side and a cusp stays sharp', () => {
  assert.deepEqual(
    [-2, 0, 1, 2, 3, 4, 6].map((d) => oneSidedEdge(d, 4)),
    [0, 0, 0.15625, 0.5, 0.84375, 1, 1]
  )
  assert.equal(oneSidedEdge(0.0001, 0), 1)
  assert.equal(oneSidedEdge(0, 0), 0)
  assert.equal(highlight(0, 0.1), 1)
  assert.equal(highlight(-3, 3), 0.5)
  assert.ok(highlight(3, 0.6) < 0.001)
  for (const v of [NaN, -1, Infinity]) {
    assert.throws(() => oneSidedEdge(1, v))
    assert.throws(() => highlight(1, v))
  }
  assert.throws(() => highlight(1, 0))
  assert.throws(() => oneSidedEdge(NaN, 1))
})
test('rim flips, clips to the object, respects holes, fractional reach and foreground cover', () => {
  const mask = Uint8Array.of(255, 255, 0, 255, 255, 0, 255)
  const cfg = { width: 7, height: 1, mask, occluder: new Uint8Array(7), light: [-2, 0], reach: 1 }
  const read = (options = {}) => [...directionalRim({ ...cfg, ...options })]
  assert.deepEqual(read(), [0, 0, 0, 255, 0, 0, 255])
  assert.deepEqual(read({ light: [1, 0] }), [0, 255, 0, 0, 255, 0, 0])
  assert.deepEqual(read({ light: [0, 1] }), new Array(7).fill(0))
  cfg.occluder[3] = 255
  cfg.occluder[6] = 127
  assert.deepEqual(read({ reach: 0.5 }), [0, 0, 0, 0, 0, 0, 64])
  for (const item of [
    { light: [0, 0] },
    { light: [NaN, 1] },
    { mask: mask.slice(1) },
    { occluder: null },
    { reach: Infinity },
    { height: 2049 },
  ])
    assert.throws(() => read(item), /INVALID_RIM/)
})
const lighting = { left: 'L', right: 'R', dark: 'D' }
const spec = {
  width: 64,
  height: 64,
  title: 'Test',
  lighting,
  groups: ['D', 'F', 'R', 'L'].map((name) => ({ name, count: 1, hidden: ['D', 'R'].includes(name) })),
  layers: ['D', 'F', 'R', 'L'].map((name) => ({
    name: name + ' plane',
    rgba: new Uint8Array(64 * 64 * 4).fill(255),
  })),
}
test('lighting requires three distinct groups with correct defaults and no competing comparison', () => {
  const { study } = compileStudy(spec)
  assert.deepEqual(study.lighting, lighting)
  assert.deepEqual(
    lightViews(lighting, study.groups).map((v) => [v.hide.join(), v.show.join()]),
    [
      ['L', 'R'],
      ['', 'D'],
      ['L', 'R,D'],
    ]
  )
  for (const patch of [
    { groups: undefined },
    { lighting: { ...lighting, dark: 'R' } },
    { lighting: { ...lighting, left: 'X' } },
    { lighting: { ...lighting, dark: 'F' } },
    { groups: spec.groups.map((g) => ({ ...g, compare: g.name === 'F' })) },
    { lighting: { ...lighting, extra: true } },
  ])
    assert.throws(() => compileStudy({ ...spec, ...patch }))
})
const child = (left, r, a = 255) => ({
  left,
  top: 0,
  imageData: { width: 1, height: 1, data: Uint8Array.of(r, 0, 0, a) },
})
const groups = spec.groups.map((g, i) => ({
  ...g,
  children: [
    [child(0, 10), child(1, 10), child(2, 10)],
    [child(1, 50)],
    [child(2, 100)],
    [child(2, 200, 128)],
  ][i],
}))
const frames = [
  [255, 255, 255, 50, 0, 0, 227, 127, 127],
  [255, 255, 255, 50, 0, 0, 100, 0, 0],
  [10, 0, 0, 50, 0, 0, 105, 0, 0],
  [10, 0, 0, 50, 0, 0, 100, 0, 0],
].map((row) => Uint8Array.from(row))
test('four-view evidence detects one-code errors, opaque spill, swapped views and incomplete records', () => {
  const verify = (frames) => verifyLightViews({ width: 3, height: 1, lighting, groups, frames })
  const result = verify(frames)
  assert.deepEqual(
    result.map((v) => v.changed),
    [[], [1], [2, 2], [2, 1, 1]]
  )
  assert.deepEqual(result.at(-1).fixed, [1, 2, 2])
  const altered = frames.map((a) => a.slice())
  altered[2][6]++
  assert.throws(() => verify(altered), /LIGHT_COMPOSITE/)
  altered[2][6]--
  altered[3][3]++
  assert.throws(() => verify(altered), /LIGHT_SPILL at 1,0/)
  assert.throws(() => verify(frames.toReversed()))
  assert.throws(() => verify(frames.slice(1)))
  assert.throws(() => verify([frames[0].slice(1), ...frames.slice(1)]))
})

test('all six ink accents replay inside their own silver, stone or glass surface', () => {
  const ids = new Set()
  for (const side of [-1, 1]) {
    const strokes = glints(side)
    for (const [k, source] of strokes.entries()) {
      const { item, data } = replayStroke(2048, 2048, source, 64)
      ids.add(source.ink.id)
      const b = item.bounds
      const probe = k === 2 ? pendant : brooch
      for (let y = b.top, n = 0; y < b.bottom; y++)
        for (let x = b.left; x < b.right; x++, n += 4) {
          if (!data[n + 3]) continue
          let inside = false
          probe(x + 0.5, y + 0.5, {
            base: (rgb, a) => {
              inside = a > 0
            },
            light() {},
          })
          assert.ok(inside, source.name + ' at ' + x + ',' + y)
        }
    }
  }
  assert.equal(ids.size, 6)
})

const code = await readFile(new URL('../apps/live/groups.js', import.meta.url), 'utf8')
test('a completed alternate disappears before the next frame, with child visibility restored for the PSD', async () => {
  const api = runInNewContext(code + ';({finishAlternate,arrangeGroups,groupLayout})', {
    check: (ok) => assert.ok(ok),
  })
  const items = spec.layers.map(({ name }, i) => ({ name, id: 100 + i, visible: true })).reverse()
  const doc = {
    layers: [...items, { id: 99, isBackgroundLayer: true }],
    get activeLayers() {
      return [this.layers[0]]
    },
    async createLayerGroup({ name, fromLayers }) {
      assert.ok(fromLayers.every((p) => p.visible))
      const g = { id: fromLayers[0].id + 20, name, layers: fromLayers, visible: true }
      this.layers.splice(this.layers.indexOf(fromLayers[0]), fromLayers.length, g)
      return g
    },
  }
  const ids = doc.layers.map((p) => p.id)
  const noop = () => {}
  const subset = doc.layers.slice(2)
  assert.throws(() => api.finishAlternate({ layers: subset }, spec, 1, [777, 99], noop))
  api.finishAlternate({ layers: subset }, spec, 1, ids.slice(3), noop)
  api.finishAlternate(doc, spec, 3, ids.slice(1), noop)
  assert.deepEqual(
    items.map((p) => p.visible),
    [true, false, true, false]
  )
  const layout = api.groupLayout(spec, ids)
  await api.arrangeGroups(doc, layout, ids, noop, true)
  assert.deepEqual(
    doc.layers.slice(0, -1).map((g) => g.visible),
    [true, false, true, false]
  )
  assert.ok(items.every((p) => p.visible))
})
for (const mode of ['normal', 'cancel', 'stale', 'partial switch', 'drift']) {
  test('switching three groups together is reversible on ' + mode, async () => {
    const roots = groups.map((g, id) => ({ id: id + 1, name: g.name, visible: !g.hidden, layers: [] }))
    const layout = groups.map((g, i) => ({ ...g, id: roots[i].id, items: [] }))
    const doc = {
      id: 9,
      width: 3,
      height: 1,
      layers: roots.toReversed().concat({ id: 5, isBackgroundLayer: true }),
    }
    const action = []
    let restored = false
    const ctx = {
      hostControl: {
        async suspendHistory() {
          action.push('enter')
          return 7
        },
        async resumeHistory(k, commit) {
          assert.equal(k, 7)
          assert.equal(commit, false)
          action.push('restore')
          restored = true
          for (const [i, r] of roots.entries()) r.visible = !groups[i].hidden
        },
      },
    }
    const review = runInNewContext(code + ';reviewVisibility', {
      Uint8Array,
      check: (ok) => assert.ok(ok),
      liveFrame: async () => {
        if (!restored) {
          assert.deepEqual(
            roots.map((r) => r.visible),
            [true, true, true, false]
          )
          if (mode === 'cancel') throw Error('cancel')
        }
      },
      require: () => ({
        imaging: {
          async getPixels() {
            action.push('read')
            return {
              level: 0,
              sourceBounds: { left: 0, top: 0, right: 3, bottom: 1 },
              imageData: {
                width: 3,
                height: 1,
                components: 3,
                colorProfile: 'sRGB IEC61966-2.1',
                getData: () => frames[restored && mode !== 'drift' ? 0 : 3],
                dispose() {
                  action.push('dispose')
                },
              },
            }
          },
        },
      }),
    })
    if (mode === 'stale') roots[0].name = 'changed'
    const guard = () => {
      if (mode === 'partial switch' && roots[0].visible && !roots[2].visible) throw Error('interrupted')
    }
    const promise = review(doc, ctx, lightViews(lighting, groups)[2], layout, 5, guard, frames[0], 0)
    if (mode === 'normal') assert.deepEqual(await promise, frames[3])
    else
      await assert.rejects(
        promise,
        mode === 'drift'
          ? /未恢复/
          : mode === 'stale'
            ? assert.AssertionError
            : mode === 'partial switch'
              ? /interrupted/
              : /cancel/
      )
    assert.deepEqual(
      roots.map((r) => r.visible),
      [false, true, false, true]
    )
    assert.deepEqual(
      action,
      mode === 'stale'
        ? []
        : ['cancel', 'partial switch'].includes(mode)
          ? ['enter', 'restore']
          : ['enter', 'read', 'dispose', 'restore', 'read', 'dispose']
    )
  })
}
test('the offline review embeds all four PNGs and treats captions as data', async () => {
  const title = '</script><a>$&'
  const args = {
    title,
    audit: { width: 3, height: 1, views: frames.map(() => ({ name: title })) },
    captures: frames,
  }
  const html = await lightingHTML(args)
  assert.ok(!html.includes(title) && !html.includes('__STUDY__'))
  assert.equal((html.match(/iVBORw0KGgo/g) || []).length, 4)
  await assert.rejects(lightingHTML({ ...args, captures: frames.slice(1) }))
})
