// Trusted local PS fixtures. Bind both the saved file and the exact set of
// replacements. A changed dependency or manual stroke needs another plan.
import assert from 'node:assert/strict'
import { initializeCanvas, readPsd } from 'ag-psd'
import { sha, maxBytes, profileHash } from '../adapters/edition.mjs'
import { canvasFits } from '../core/drawing/canvas.mjs'
import { verifyComposites } from '../core/drawing/light-check.mjs'
const box = ({ left, top, right, bottom }) => ({ left, top, right, bottom })
const inside = (r, x, y) => x >= r.left && y >= r.top && x < r.right && y < r.bottom
function valid(r, w, h) {
  return (
    Object.values(box(r)).every(Number.isInteger) &&
    r.left >= 0 &&
    r.top >= 0 &&
    r.left < r.right &&
    r.top < r.bottom &&
    r.right <= w &&
    r.bottom <= h
  )
}
function digest(data) {
  const copy = Buffer.from(data)
  for (let i = 0; i < copy.length; i += 4) if (!copy[i + 3]) copy.fill(0, i, i + 3)
  return sha(copy)
}
export function readResume(bytes) {
  assert.ok(
    bytes.length <= maxBytes &&
      bytes.toString('ascii', 0, 4) === '8BPS' &&
      bytes.readUInt16BE(4) === 1 &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3 &&
      canvasFits(bytes.readUInt32BE(18), bytes.readUInt32BE(14))
  )
  initializeCanvas(
    () => {
      throw Error('canvas')
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  )
  const doc = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  const {
    width,
    height,
    children: [paper, ...groups],
    imageResources: res,
    imageData,
  } = doc
  assert.ok(sha(res.iccProfile) === profileHash && !doc.linkedFiles?.length && !doc.artboards)
  assert.ok(
    !paper.hidden &&
      paper.imageData.data.length === width * height * 4 &&
      paper.imageData.data.every((v) => v === 255)
  )
  const map = new Map(),
    tree = []
  for (const g of groups) {
    assert.ok(
      g.children &&
        g.blendMode === 'pass through' &&
        g.opacity === 1 &&
        !g.mask &&
        !g.vectorMask &&
        !g.effects &&
        !g.clipping
    )
    const row = { id: g.id, name: g.name, hidden: !!g.hidden, children: [] }
    tree.push(row)
    for (const l of g.children) {
      assert.ok(
        !map.has(l.id) &&
          !l.hidden &&
          !l.children &&
          l.opacity === 1 &&
          l.blendMode === 'normal' &&
          !l.mask &&
          !l.vectorMask &&
          !l.effects &&
          !l.clipping &&
          !l.adjustment
      )
      const entry = { id: l.id, name: l.name, bounds: box(l), hash: digest(l.imageData.data) }
      map.set(l.id, { entry, data: l.imageData.data, group: row })
      row.children.push(entry)
    }
  }
  const rgb = Buffer.alloc(width * height * 3)
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    assert.equal(imageData.data[j + 3], 255)
    for (let k = 0; k < 3; k++) rgb[i + k] = imageData.data[j + k]
  }
  verifyComposites({ width, height, groups, frames: [rgb], views: [{ name: 'saved', show: [], hide: [] }] })
  return {
    source: sha(bytes),
    width,
    height,
    map,
    tree,
    paths: res.savedPaths || [],
    rgb,
    imageData,
    paper: [paper.id, paper.name],
  }
}

export function bindResume(base, { expected, mark, patches, frozen, expression }) {
  if (base.source !== expected) throw Error('STALE_REVISION')
  assert.ok(Array.isArray(frozen) && frozen.length && frozen.every((r) => valid(r, base.width, base.height)))
  const item = base.map.get(mark.id)
  assert.ok(item && !item.group.hidden && sha(item.data) === mark.hash)
  const b = item.entry.bounds
  assert.ok(frozen.some((r) => inside(r, b.left, b.top) && inside(r, b.right - 1, b.bottom - 1)))
  assert.ok(
    patches.length >= 1 && patches.length <= 4 && new Set(patches.map((p) => p.id)).size === patches.length
  )
  const changes = patches.map(({ id, previous, bounds, region, data }) => {
    const src = base.map.get(id)
    if (!src || src.entry.hash !== previous || src.group.hidden || id === mark.id)
      throw Error('DEPENDENCY_CONFLICT')
    assert.ok(valid(region, base.width, base.height) && valid(bounds, base.width, base.height))
    assert.ok(data.length === 4 * (bounds.right - bounds.left) * (bounds.bottom - bounds.top))
    const before = src.entry.bounds
    // Whenever the crop moves, both old and new extents must fit.
    if (JSON.stringify(box(bounds)) !== JSON.stringify(box(before))) {
      for (const b of [before, bounds])
        assert.ok(inside(region, b.left, b.top) && inside(region, b.right - 1, b.bottom - 1))
    }
    const hash = digest(data)
    assert.ok(hash !== previous || JSON.stringify(box(bounds)) !== JSON.stringify(box(before)))
    const srcWidth = before.right - before.left,
      dstWidth = bounds.right - bounds.left
    for (let y = Math.min(before.top, bounds.top); y < Math.max(before.bottom, bounds.bottom); y++)
      for (let x = Math.min(before.left, bounds.left); x < Math.max(before.right, bounds.right); x++) {
        if (inside(region, x, y) && !frozen.some((r) => inside(r, x, y))) continue
        const i = 4 * ((y - before.top) * srcWidth + x - before.left),
          j = 4 * ((y - bounds.top) * dstWidth + x - bounds.left)
        const a = inside(before, x, y) ? src.data[i + 3] : 0,
          d = inside(bounds, x, y) ? data[j + 3] : 0
        if (a !== d || (a && [0, 1, 2].some((k) => src.data[i + k] !== data[j + k])))
          throw Error('LAYER_SPILL')
      }
    return { before: src.entry, bounds: box(bounds), region: box(region), hash }
  })
  if (expression) {
    const [a, b] = expression
    assert.ok(
      a !== b &&
        base.tree.find((g) => g.id === a)?.hidden === false &&
        base.tree.find((g) => g.id === b)?.hidden === true
    )
    assert.ok(changes.every((p) => base.map.get(p.before.id).group.id !== a))
  }
  return {
    source: base.source,
    width: base.width,
    height: base.height,
    paths: base.paths.length,
    mark: item.entry,
    changes,
    frozen,
    expression,
  }
}
export function confirmResume(before, after, plan, expressions = []) {
  assert.ok(before.source === plan.source && before.width === after.width && before.height === after.height)
  assert.deepEqual(after.paths, before.paths)
  assert.deepEqual(after.paper, before.paper)
  const tree = structuredClone(before.tree),
    regions = []
  const at = (im, b, x, y) => ((y - b.top) * (b.right - b.left) + x - b.left) * 4
  for (const { before: entry, bounds, region, hash } of plan.changes) {
    const source = before.map.get(entry.id),
      next = after.map.get(entry.id)
    assert.deepEqual(source.entry, entry)
    const target = tree.flatMap((g) => g.children).find((l) => l.id === entry.id)
    Object.assign(target, { bounds, hash })
    const b = entry.bounds
    for (let y = Math.min(b.top, bounds.top); y < Math.max(b.bottom, bounds.bottom); y++)
      for (let x = Math.min(b.left, bounds.left); x < Math.max(b.right, bounds.right); x++) {
        if (inside(region, x, y) && !plan.frozen.some((r) => inside(r, x, y))) continue
        const i = at(source, b, x, y),
          j = at(next, bounds, x, y)
        const a = inside(b, x, y) ? source.data[i + 3] : 0,
          d = inside(bounds, x, y) ? next.data[j + 3] : 0
        if (a !== d || (a && [0, 1, 2].some((k) => source.data[i + k] !== next.data[j + k])))
          throw Error('LAYER_SPILL')
      }
    regions.push(region)
  }
  if (plan.expression) {
    for (const id of plan.expression) {
      const g = tree.find((g) => g.id === id)
      g.hidden = !g.hidden
    }
    regions.push(...expressions)
  }
  assert.deepEqual(tree, after.tree)
  assert.deepEqual(after.map.get(plan.mark.id).entry, plan.mark)
  for (const [id, item] of before.map)
    if (!plan.changes.some((c) => c.before.id === id))
      assert.equal(sha(item.data), sha(after.map.get(id).data))
  let changed = 0
  for (let i = 0; i < before.rgb.length; i += 3) {
    if (
      before.rgb[i] === after.rgb[i] &&
      before.rgb[i + 1] === after.rgb[i + 1] &&
      before.rgb[i + 2] === after.rgb[i + 2]
    )
      continue
    const x = (i / 3) % before.width,
      y = Math.floor(i / 3 / before.width)
    if (!regions.some((r) => inside(r, x, y)) || plan.frozen.some((r) => inside(r, x, y)))
      throw Error('COMPOSITE_SPILL')
    changed++
  }
  assert.ok(changed > 0)
  return {
    source: plan.source,
    after: after.source,
    changed,
    unchanged: after.map.size + 1 - plan.changes.length,
    paths: after.paths.length,
    mark: plan.mark.id,
  }
}
