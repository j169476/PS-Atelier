// Fixed, trusted studies only. Accept one new manual pixel layer above the
// last effect and then one in-place replacement under its own pinned mask.
import { readPsd, initializeCanvas } from 'ag-psd'
import assert from 'node:assert/strict'
import { sha, decodeEdition } from '../adapters/edition.mjs'
import { checkRig } from '../core/drawing/variants.mjs'
import { verifyComposites } from '../core/drawing/light-check.mjs'
const bounds = ({ left, top, right, bottom }) => ({ left, top, right, bottom })
const fits = (b, r) => b.left >= r.left && b.top >= r.top && b.right <= r.right && b.bottom <= r.bottom

function revision(bytes, width, height) {
  decodeEdition(bytes)
  initializeCanvas(
    () => {
      throw Error('canvas')
    },
    (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
  )
  const doc = readPsd(bytes, { skipThumbnail: true, useImageData: true })
  assert.ok(doc.width === width && doc.height === height)
  const pixels = new Map()
  function record(l) {
    const { id, name, hidden = false, opacity, blendMode } = l
    assert.ok(!l.mask && !l.vectorMask && !l.effects && !l.adjustment && !l.clipping && opacity === 1)
    const info = { id, name, hidden, blendMode }
    if (l.children) {
      assert.equal(blendMode, 'pass through')
      return { ...info, children: l.children.map(record) }
    }
    assert.equal(blendMode, 'normal')
    assert.ok(!pixels.has(id))
    pixels.set(id, l.imageData.data)
    return { ...info, bounds: bounds(l), hash: sha(l.imageData.data) }
  }
  const tree = doc.children.map(record)
  const [background, ...groups] = doc.children
  assert.ok(
    !background.hidden &&
      !background.children &&
      background.imageData.data.length === width * height * 4 &&
      background.imageData.data.every((v) => v === 255)
  )
  assert.ok(groups.every((g) => g.children && g.children.every((l) => !l.hidden && !l.children)))
  const rgb = Buffer.alloc(width * height * 3)
  const data = doc.imageData.data
  for (let i = 0, j = 0; i < data.length; i += 4) {
    rgb[j++] = data[i]
    rgb[j++] = data[i + 1]
    rgb[j++] = data[i + 2]
  }
  verifyComposites({ width, height, groups, views: [{ name: 'saved', show: [], hide: [] }], frames: [rgb] })
  return { tree, pixels, paths: doc.imageResources.savedPaths, composite: doc.imageData.data }
}
function changes(a, b, width, box) {
  assert.equal(a.length, b.length)
  let count = 0
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2] && a[i + 3] === b[i + 3]) continue
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width)
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) throw Error('EDIT_SPILL')
    count++
  }
  assert.ok(count > 0)
  return count
}
function inspectHand({ master, hand, audit }) {
  const { width, height, variants, groups, layers } = audit
  assert.equal(sha(master), audit.psd)
  checkRig({ width, height, variants, groups, layers })
  const original = revision(master, width, height),
    edited = revision(hand, width, height)
  assert.deepEqual(edited.paths, original.paths)
  const expected = structuredClone(edited.tree)
  const parent = expected.at(-1)
  assert.ok(!parent.hidden && ![...variants.lights, ...variants.expressions].includes(parent.name))
  const mark = parent.children.pop()
  assert.ok(!mark.hidden && !mark.children && !original.pixels.has(mark.id))
  assert.ok(variants.frozen.some((box) => fits(mark.bounds, box)))
  assert.deepEqual(expected, original.tree)
  const targets = expected.flatMap((g) => g.children ?? []).filter((l) => l.name === variants.accessory.layer)
  assert.equal(targets.length, 1)
  const target = targets[0]
  assert.ok(!target.hidden && fits(target.bounds, variants.accessory.bounds))
  const manualChanges = changes(original.composite, edited.composite, width, mark.bounds)
  return {
    edited,
    proof: {
      master: sha(master),
      hand: sha(hand),
      manualChanges,
      mark,
      target,
      paths: edited.paths?.length ?? 0,
    },
  }
}
export function checkHand(inputs) {
  return inspectHand(inputs).proof
}
export function checkReplacement({ master, hand, audit, after, replacement }) {
  const { proof, edited: a } = inspectHand({ master, hand, audit })
  const { width, height } = audit
  const b = revision(after, width, height)
  assert.deepEqual(a.paths, b.paths)
  const expected = structuredClone(a.tree)
  const item = expected.flatMap((g) => g.children ?? []).find((l) => l.id === proof.target.id)
  const old = a.pixels.get(item.id)
  assert.equal(old.length, replacement.length)
  const clean = Buffer.from(replacement)
  for (let i = 0; i < clean.length; i += 4) {
    if (clean[i + 3] !== old[i + 3]) throw Error('ACCESSORY_ALPHA')
    if (!clean[i + 3]) clean.set(old.subarray(i, i + 3), i)
  }
  item.hash = sha(clean)
  assert.notEqual(item.hash, proof.target.hash)
  assert.deepEqual(b.tree, expected)
  const count = changes(a.composite, b.composite, width, proof.target.bounds)
  return {
    ...proof,
    after: sha(after),
    replacement: item.hash,
    unchangedLayers: b.pixels.size - 1,
    changed: count,
  }
}
