import { ensure, limits } from './contracts.mjs'
import { width, height, area } from './pixels.mjs'

// Document coordinates. Raw planes carry *stored* straight RGBA, including
// hidden color on existing layers. A new layer has no prior hidden RGB.
function plane(p, w, h, gray = false) {
  if (!p) return null
  const { left, top, right, bottom, data } = p
  ensure(
    [left, top, right, bottom].every(Number.isInteger) &&
      left >= 0 &&
      top >= 0 &&
      right <= w &&
      bottom <= h &&
      width(p) > 0 &&
      height(p) > 0
  )
  ensure((data instanceof Uint8Array || data instanceof Uint8ClampedArray) && data.length === area(p) * 4)
  if (gray) ensure(Number.isInteger(p.outside) && p.outside >= 0 && p.outside <= 255)
  return { ...p, stride: width(p) }
}
function offset(p, x, y) {
  return p && x >= p.left && x < p.right && y >= p.top && y < p.bottom
    ? 4 * ((y - p.top) * p.stride + x - p.left)
    : -1
}
function differs(a, b, i, j, gray, fresh) {
  if (gray) return (i < 0 ? (a?.outside ?? 255) : a.data[i]) !== (j < 0 ? (b?.outside ?? 255) : b.data[j])
  if (fresh) return j >= 0 && b.data[j + 3] !== 0
  for (let c = 0; c < 4; c++) if ((i < 0 ? 0 : a.data[i + c]) !== (j < 0 ? 0 : b.data[j + c])) return true
  return false
}
function stat() {
  return { count: 0, bounds: null }
}
function mark(s, x, y) {
  s.count++
  const b = s.bounds
  if (!b) s.bounds = { left: x, top: y, right: x + 1, bottom: y + 1 }
  else {
    b.left = Math.min(b.left, x)
    b.top = Math.min(b.top, y)
    b.right = Math.max(b.right, x + 1)
    b.bottom = Math.max(b.bottom, y + 1)
  }
}
function crop(a, b, gray, fresh, { bounds, plane, index }) {
  const w = width(bounds),
    h = height(bounds)
  ensure(w > 0 && h > 0 && area(bounds) <= limits.regionPixels, 'LIMIT_EXCEEDED')
  const bytes = new Uint8Array(w * h * 12)
  function copy(p, i, k) {
    if (gray) {
      const v = i < 0 ? (p?.outside ?? 255) : p.data[i]
      bytes[k] = bytes[k + 1] = bytes[k + 2] = v
      bytes[k + 3] = 255
    } else if (i >= 0 && p.data[i + 3]) bytes.set(p.data.subarray(i, i + 4), k)
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = offset(a, x + bounds.left, y + bounds.top),
        j = offset(b, x + bounds.left, y + bounds.top)
      const k = (3 * w * y + x) * 4
      copy(a, i, k)
      copy(b, j, k + 4 * w)
      const d = k + 8 * w
      if (differs(a, b, i, j, gray, fresh)) bytes[d] = bytes[d + 1] = bytes[d + 2] = 255
      bytes[d + 3] = 255
    }
  return {
    bytes,
    width: 3 * w,
    height: h,
    bounds,
    plane,
    ...(index === undefined ? {} : { index }),
    panels: ['before', 'after', 'changed'],
  }
}

export function compareFrames(before, after, args) {
  const { width: w, height: h } = before
  ensure(
    w === after.width &&
      h === after.height &&
      Number.isInteger(w) &&
      Number.isInteger(h) &&
      w > 0 &&
      h > 0 &&
      w <= 1536 &&
      h <= 1536
  )
  const { regions, evidence, addedLayers, addedPaths, expect = 'visible' } = args
  const old = before.layers,
    now = after.layers
  const issues = new Set(),
    changes = [],
    hitmap = new Uint8Array(w * h)
  const layerDelta = now.length - old.length,
    pathDelta = after.paths.length - before.paths.length
  if (layerDelta !== addedLayers || pathDelta !== addedPaths) issues.add('STRUCTURE')
  if (before.paths.some((path, i) => path !== after.paths[i])) issues.add('PROTECTED_PATH')
  const hits = regions.map((bounds) => ({ bounds, raw: 0, mask: 0, visible: 0 }))
  let image
  function scan(a, b, kind, index, fresh = false) {
    const gray = kind === 'mask'
    a = plane(a, w, h, gray)
    b = plane(b, w, h, gray)
    if (kind === 'composite') ensure(a && b && area(a) === w * h && area(b) === w * h)
    if (evidence?.plane === kind && evidence.index === index) image = crop(a, b, gray, fresh, evidence)
    const changed = stat()
    if (!a && !b) return changed
    const left = gray ? 0 : Math.min(a?.left ?? w, b?.left ?? w),
      right = gray ? w : Math.max(a?.right ?? 0, b?.right ?? 0)
    const top = gray ? 0 : Math.min(a?.top ?? h, b?.top ?? h),
      bottom = gray ? h : Math.max(a?.bottom ?? 0, b?.bottom ?? 0)
    const bit = kind === 'composite' ? 1 : gray ? 4 : 2
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        if (!differs(a, b, offset(a, x, y), offset(b, x, y), gray, fresh)) continue
        mark(changed, x, y)
        hitmap[y * w + x] |= bit
      }
    return changed
  }
  const composite = scan(before.composite, after.composite, 'composite')
  for (let i = 0; i < Math.max(old.length, now.length); i++) {
    const a = old[i],
      b = now[i],
      fresh = !a
    const paper = (a?.implicit || b?.implicit) && a?.paper && b?.paper
    const structure = fresh
      ? 'added'
      : !b
        ? 'removed'
        : !paper && a.signature !== b.signature
          ? 'changed'
          : 'same'
    if (!fresh && structure !== 'same') issues.add('STRUCTURE')
    const raw = scan(a?.pixels, b?.pixels, 'layer', i, fresh)
    if (!fresh && raw.count) issues.add('PROTECTED_LAYER')
    if (fresh && !raw.count) issues.add('EMPTY_LAYER')
    const mask = a?.mask || b?.mask ? scan(a?.mask, b?.mask, 'mask', i, fresh) : undefined
    if (!fresh && mask?.count && args.maskIndex !== i) issues.add('PROTECTED_MASK')
    if (raw.count || mask || structure !== 'same')
      changes.push({ index: i, structure, raw, ...(mask ? { mask } : {}) })
  }
  const outside = stat(),
    actual = stat(),
    raw = stat(),
    masks = stat()
  for (let i = 0; i < hitmap.length; i++) {
    const flags = hitmap[i]
    if (!flags) continue
    const x = i % w,
      y = Math.floor(i / w)
    mark(actual, x, y)
    if (flags & 2) mark(raw, x, y)
    if (flags & 4) mark(masks, x, y)
    let allowed = false
    for (const hit of hits) {
      const r = hit.bounds
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
        allowed = true
        if (flags & 2) hit.raw++
        if (flags & 1) hit.visible++
        if (flags & 4) hit.mask++
      }
    }
    if (!allowed) mark(outside, x, y)
  }
  if (outside.count) issues.add(expect === 'unchanged' ? 'UNEXPECTED_CHANGE' : 'OUT_OF_BOUNDS')
  const absentMask =
    args.maskIndex !== undefined && (!old[args.maskIndex]?.mask || !now[args.maskIndex]?.mask)
  if (expect !== 'unchanged' && !absentMask) {
    if (!actual.count) issues.add('NO_CHANGE')
    else if (
      hits.some(
        (r) => !(args.maskIndex !== undefined ? r.mask : r.raw) || (expect === 'visible' && !r.visible)
      )
    )
      issues.add('MISSING_EFFECT')
  }
  const missing = (evidence && !image) || absentMask
  const verdict = issues.size ? 'FAIL' : missing ? 'INCONCLUSIVE' : 'PASS'
  if (missing) issues.add('PLANE_UNAVAILABLE')
  return {
    report: {
      verdict,
      reasons: [...issues],
      expect,
      actual,
      raw,
      composite,
      masks,
      outside,
      regions: hits,
      structure: { layersBefore: old.length, layersAfter: now.length, layerDelta, pathDelta, changes },
    },
    image,
  }
}
