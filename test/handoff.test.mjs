import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const source = await readFile('apps/uxp/live.js', 'utf8')
const { brushTarget, prepareBrushLayer } = runInNewContext(source + ';({brushTarget,prepareBrushLayer})', {
  require(name) {
    assert.equal(name, 'photoshop')
    return { constants: { ElementPlacement: { PLACEBEFORE: 'before' } } }
  },
})
function fixture(where) {
  const group = { id: 8, kind: 'group', visible: true, layers: [{ id: 3 }] }
  const guide = { id: 12, kind: 'group', visible: false, layers: [{ id: 11 }] }
  const top = where?.startsWith('guide') ? guide : group
  const layer = {
    id: 9,
    kind: 'pixel',
    visible: true,
    opacity: 100,
    async move(to, position) {
      assert.equal(to, top)
      assert.equal(position, 'before')
      assert.equal(group.layers.shift(), layer)
      doc.layers.unshift(layer)
      if (where === 'guide-reveal') guide.visible = true
      if (where === 'guide-loss') group.layers.pop()
    },
  }
  const doc = {
    layers: top === guide ? [guide, group, { id: 1 }] : [group, { id: 1 }],
    activeLayers: [top],
    selection: {},
    async createLayer({ name }) {
      layer.name = name
      if (where === 'root') this.layers.unshift(layer)
      else if (where === 'below') group.layers.push(layer)
      else group.layers.unshift(layer)
      if (where !== 'unselected') this.activeLayers = [layer]
      if (where === 'drift') this.layers.push({ id: 2 })
      if (where === 'guide-change') group.layers[1] = { id: 26 }
      return layer
    },
  }
  return { doc, layer, group }
}

test('an expanded top folder releases only its newly selected first child', async () => {
  const { doc, layer, group } = fixture()
  const target = await prepareBrushLayer(doc, () => {})
  assert.equal(brushTarget(doc, target.id, target.name), layer)
  assert.deepEqual(group.layers, [{ id: 3 }])
  assert.deepEqual(
    doc.layers.map((x) => x.id),
    [9, 8, 1]
  )
})
test('a hidden guide group stays hidden above the original artwork and below the new paint layer', async () => {
  const { doc, layer, group } = fixture('guide')
  const guide = doc.layers[0]
  const target = await prepareBrushLayer(doc, () => {})
  assert.equal(brushTarget(doc, target.id, target.name), layer)
  assert.deepEqual(
    doc.layers.map((l) => l.id),
    [9, 12, 8, 1]
  )
  assert.deepEqual(group.layers, [{ id: 3 }])
  assert.deepEqual(guide.layers, [{ id: 11 }])
  assert.equal(guide.visible, false)
  for (const where of ['guide-reveal', 'guide-loss', 'guide-change']) {
    await assert.rejects(
      prepareBrushLayer(fixture(where).doc, () => {}),
      /BRUSH_LAYER_ORDER/
    )
  }
})
test('unexpected insertion, selection, cancellation or order changes prevent handoff', async () => {
  for (const where of ['below', 'unselected', 'drift']) {
    const { doc, group } = fixture(where)
    await assert.rejects(
      prepareBrushLayer(doc, () => {}),
      /BRUSH_LAYER_ORDER/
    )
    if (where !== 'drift') assert.equal(doc.layers[0], group)
  }
  const { doc, group } = fixture()
  let calls = 0
  await assert.rejects(
    prepareBrushLayer(doc, () => {
      if (++calls === 2) throw Error('cancel')
    }),
    /cancel/
  )
  assert.equal(doc.layers[0], group)
})
test('no handoff to a locked, hidden, clipped or ambiguous target', async () => {
  const { doc, layer } = fixture('root')
  const target = await prepareBrushLayer(doc, () => {})
  const check = () => brushTarget(doc, target.id, target.name)
  for (const [k, v] of Object.entries({
    kind: 'group',
    visible: false,
    locked: true,
    allLocked: true,
    pixelsLocked: true,
    transparentPixelsLocked: true,
    isBackgroundLayer: true,
    isClippingMask: true,
    opacity: 0,
    name: 'other',
  })) {
    const previous = layer[k]
    layer[k] = v
    assert.throws(check, /BRUSH_LAYER_UNAVAILABLE/)
    layer[k] = previous
  }
  doc.selection.bounds = { left: 5 }
  assert.throws(check, /BRUSH_LAYER_UNAVAILABLE/)
  doc.selection.bounds = null
  doc.activeLayers.push(doc.layers[1])
  assert.throws(check, /BRUSH_LAYER_UNAVAILABLE/)
})
