import test from 'node:test'
import assert from 'node:assert/strict'
import { compileStudy } from '../scripts/build-live.mjs'
import { variantCase } from '../scripts/variant-case.mjs'
import { variantViews, checkExpressionScope } from '../core/drawing/variants.mjs'
import { verifyComposites } from '../core/drawing/light-check.mjs'
import { variantHTML } from '../scripts/variant-review.mjs'
import { checkHand } from '../scripts/audit-variant-edit.mjs'
import { runInNewContext } from 'node:vm'
function sample() {
  const { study, planes } = compileStudy(variantCase())
  const { width, height, groups, variants, layers } = study
  const views = variantViews(variants, groups)
  let pos = 0
  for (const g of groups) {
    g.children = []
    for (let i = 0; i < g.count; i++, pos++) {
      const { left, top, right, bottom } = layers[pos].bounds
      g.children.push({
        left,
        top,
        imageData: { width: right - left, height: bottom - top, data: planes.get(pos) },
      })
    }
  }
  // Independent reference: choose slots by index directly, no show/hide plan.
  const frames = Array.from({ length: 6 }, (_, i) => {
    const rgb = Buffer.alloc(3 * width * height, 255)
    for (const group of groups) {
      if (variants.lights.includes(group.name) && variants.lights[i < 3 ? 0 : 1] !== group.name) continue
      if (variants.expressions.includes(group.name) && variants.expressions[i % 3] !== group.name) continue
      for (const layer of group.children) {
        const im = layer.imageData
        for (let y = 0; y < im.height; y++)
          for (let x = 0; x < im.width; x++) {
            const from = 4 * (y * im.width + x),
              to = 3 * ((y + layer.top) * width + x + layer.left),
              a = im.data[from + 3]
            for (let k = 0; k < 3; k++)
              rgb[to + k] = Math.round((rgb[to + k] * (255 - a) + im.data[from + k] * a) / 255)
          }
      }
    }
    return rgb
  })
  return { ...study, frames, views }
}
test('three expressions in two lights match a separate slot compositor and all six local pairs', () => {
  const s = sample()
  const plans = runInNewContext('(' + variantViews.toString() + ')(variants,groups)', s)
  assert.deepEqual(JSON.parse(JSON.stringify(plans)), s.views)
  assert.deepEqual(s.views[0].show, [])
  assert.deepEqual(s.views[5].hide, ['Rest', 'Sun'])
  assert.deepEqual(s.views[5].show, ['Surprise', 'Shade'])
  assert.deepEqual(
    verifyComposites(s).map((x) => x.peakError),
    [0, 0, 0, 0, 0, 0]
  )
  const pairs = checkExpressionScope(s)
  assert.equal(pairs.length, 6)
  assert.ok(pairs.every((p) => p.counts.length === 3 && p.counts.every((x) => x > 0)))
})
test('missing, stale, swapped, empty and out-of-scope frames stop the review', () => {
  const s = sample()
  s.frames[2][3 * (104 * s.width + 57)] ^= 1
  assert.throws(() => checkExpressionScope(s), /SPILL/)
  assert.throws(() => verifyComposites(s))
  s.frames[2][3 * (104 * s.width + 57)] ^= 1
  ;[s.frames[3], s.frames[4]] = [s.frames[4], s.frames[3]]
  assert.throws(() => verifyComposites(s))
  s.frames[2] = s.frames[0]
  assert.throws(() => checkExpressionScope(s), /MISSING/)
  s.frames.pop()
  assert.throws(() => verifyComposites(s))
  assert.throws(() => checkExpressionScope(s))
})
test('ambiguous bindings, changed anchors, scope drift and conflicting review types fail before Live', () => {
  for (const mutate of [
    (s) => (s.variants.expressions[1] = 'Sun'),
    (s) => (s.variants.lights[1] = 'Absent'),
    (s) => (s.variants.regions[0].left = 34),
    (s) => (s.variants.regions[1].left = 34),
    (s) => (s.variants.anchors[0].x = 128),
    (s) => (s.variants.anchors[0].name = 'right'),
    (s) => (s.variants.frozen[0].top = 70),
    (s) => (s.variants.accessory.layer = 'Eye 0-0'),
    (s) => (s.variants.accessory.bounds.right = 65),
    (s) => (s.variants.accessory.layer = 'missing'),
    (s) => (s.groups[2].hidden = false),
    (s) => (s.groups[0].compare = true),
    (s) => (s.lighting = { left: 'Sun', right: 'Shade', dark: 'Smile' }),
    (s) => (s.layers[2].rgba[3] = 1),
  ]) {
    const s = variantCase()
    mutate(s)
    assert.throws(() => compileStudy(s))
  }
})
test('manual proofs reject an unrelated master before opening a PSD', () => {
  assert.throws(
    () => checkHand({ master: Buffer.alloc(120), audit: { psd: 'stale' } }),
    assert.AssertionError
  )
})
test('offline variant viewer keeps untrusted captions inside the data block', async () => {
  const title = '</script><script>bad()</script>$&'
  const audit = sample()
  const html = await variantHTML(
    { audit, title },
    audit.frames.map((bytes) => ({ bytes }))
  )
  assert.ok(!html.includes(title) && !html.includes('__DATA__'))
  assert.equal(html.match(/data:image\/png;base64/g).length, 6)
  new Function(html.split('<script>')[1].split('</script>')[0])
})
