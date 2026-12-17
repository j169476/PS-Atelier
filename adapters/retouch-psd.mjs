import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { initializeCanvas, readPsd } from 'ag-psd'
import { ensure } from '../core/contracts.mjs'
import { retouchLayer, tipComponent } from '../core/drawing/retouch.mjs'

export const fingerprint = (bytes) => createHash('sha512').update(bytes).digest('hex')
const valid = (v) => ensure(v, 'CHECKPOINT_INVALID')
export function documentPSD(bytes) {
  valid(
    bytes.length <= 64 * 1024 * 1024 &&
      bytes.toString('ascii', 0, 4) === '8BPS' &&
      bytes.readUInt16BE(4) === 1 &&
      bytes.readUInt32BE(14) === 1200 &&
      bytes.readUInt32BE(18) === 1600 &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3
  )
  initializeCanvas(
    () => {
      throw Error('Unexpected canvas')
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(4 * width * height) })
  )
  const doc = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  valid(!doc.linkedFiles?.length && !doc.artboards && doc.children.length <= 17 && !doc.children[0].children)
  const ids = new Set()
  for (const [i, group] of doc.children.entries()) {
    if (i) valid(group.children?.length > 0)
    for (const l of [group, ...(group.children ?? [])]) {
      valid(
        !l.mask &&
          !l.realMask &&
          !l.effects &&
          !l.vectorMask &&
          !l.adjustment &&
          !l.placedLayer &&
          !l.text &&
          !l.clipping
      )
      valid(!ids.has(l.id) && Number.isInteger(l.id) && l.opacity === 1)
      ids.add(l.id)
      if (i && l === group) {
        valid(l.blendMode === 'pass through')
        continue
      }
      valid(
        !l.children &&
          !l.hidden &&
          l.blendMode === 'normal' &&
          l.left >= 0 &&
          l.top >= 0 &&
          l.right <= doc.width &&
          l.bottom <= doc.height
      )
      valid(l.imageData?.width === l.right - l.left && l.imageData.height === l.bottom - l.top)
    }
  }
  valid(ids.size <= 81)
  return doc
}
export function layerFor(doc, target) {
  const group = doc.children.find((l) => l.id === target.group)
  const l = group?.children?.find((l) => l.id === target.id)
  valid(
    l &&
      !group.hidden &&
      l.name === target.name &&
      !l.protected?.all &&
      !l.protected?.composite &&
      !l.protected?.transparency
  )
  return l
}
const shape = (doc) =>
  doc.children.map((group) => {
    const meta = ({ imageData, children, timestamp, opened, ...rest }) => rest
    return [meta(group), group.children?.map(meta)]
  })
export function checkRevision(before, after, targets) {
  valid(isDeepStrictEqual(shape(before), shape(after)))
  valid(isDeepStrictEqual(before.imageResources?.savedPaths, after.imageResources?.savedPaths))
  const { width, height } = before
  valid(width === after.width && height === after.height)
  const edited = new Map(
    targets.map((t) => [t.id, { target: t, expected: retouchLayer(layerFor(before, t), t) }])
  )
  valid(edited.size > 0 && edited.size === targets.length)
  const changes = new Uint8Array(width * height)
  const flat = (doc) => doc.children.flatMap((g) => g.children ?? [g])
  const output = flat(after)
  let protectedLayers = 0
  const results = []
  for (const [i, layer] of flat(before).entries()) {
    const a = layer.imageData.data,
      b = output[i].imageData.data
    const edit = edited.get(layer.id)
    valid(
      Buffer.from(b.buffer, b.byteOffset, b.length).equals(
        edit?.expected ?? Buffer.from(a.buffer, a.byteOffset, a.length)
      )
    )
    if (!edit) {
      protectedLayers++
      continue
    }
    const { target } = edit,
      r = target.region
    const selected = target.kind === 'tip' ? tipComponent(layer, target) : null
    let neighbors = 0
    let changed = 0,
      alpha = 0
    const flag = 1 << results.length
    for (let j = 0; j < a.length; j += 4) {
      if (selected && a[j + 3] && !selected[j / 4]) {
        const u = layer.left + ((j / 4) % layer.imageData.width),
          v = layer.top + Math.floor(j / 4 / layer.imageData.width)
        if (u >= r.left && u < r.right && v >= r.top && v < r.bottom) neighbors++
        valid(a[j] === b[j] && a[j + 1] === b[j + 1] && a[j + 2] === b[j + 2] && a[j + 3] === b[j + 3])
      }
      if (a[j] === b[j] && a[j + 1] === b[j + 1] && a[j + 2] === b[j + 2] && a[j + 3] === b[j + 3]) continue
      const x = layer.left + ((j / 4) % layer.imageData.width),
        y = layer.top + Math.floor(j / 4 / layer.imageData.width)
      valid(x >= r.left && x < r.right && y >= r.top && y < r.bottom)
      if (selected)
        valid(
          x < target.protect.left ||
            x >= target.protect.right ||
            y < target.protect.top ||
            y >= target.protect.bottom
        )
      if (target.kind === 'light') valid(a[j + 3] && a[j + 3] === b[j + 3])
      if (a[j + 3] !== b[j + 3]) alpha++
      changes[y * width + x] |= flag
      changed++
    }
    valid(changed > 0 && (target.kind === 'light' || alpha > 0))
    results.push({ id: layer.id, changed, alpha, visible: 0, neighbors })
  }
  const a = before.imageData.data,
    b = after.imageData.data
  valid(a.length === width * height * 4 && a.length === b.length)
  let composite = 0,
    left = width,
    top = height,
    right = 0,
    bottom = 0
  for (let i = 0; i < changes.length; i++) {
    const j = i * 4
    valid(a[j + 3] === 255 && b[j + 3] === 255)
    if (a[j] === b[j] && a[j + 1] === b[j + 1] && a[j + 2] === b[j + 2]) continue
    valid(changes[i])
    const x = i % width,
      y = Math.floor(i / width)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + 1)
    bottom = Math.max(bottom, y + 1)
    composite++
    for (const [k, t] of results.entries()) if (changes[i] === 1 << k) t.visible++
  }
  // Each light must have evidence outside the overlap with the other light.
  valid(results.length === edited.size && results.every((t) => t.visible > 0))
  return {
    verdict: 'PASS',
    protectedLayers,
    targets: results,
    composite,
    bounds: { left, top, right, bottom },
    outside: 0,
    paths: before.imageResources?.savedPaths?.length ?? 0,
  }
}
