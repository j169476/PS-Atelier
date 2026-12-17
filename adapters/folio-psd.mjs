import { writePsdBuffer, readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { demand } from '../core/studio.mjs'
import { bootPSD, hash, fileLimit } from './folio-store.mjs'
import { profileHash } from './edition.mjs'

export const blank = ({ width, height }) => ({
  width,
  height,
  data: new Uint8ClampedArray(width * height * 4),
})
export const full = ({ width, height }) => ({ left: 0, top: 0, right: width, bottom: height })
export const bounds = (p) =>
  p
    ? { left: p.left || 0, top: p.top || 0, right: (p.left || 0) + p.width, bottom: (p.top || 0) + p.height }
    : null
export function crop(p, { left, top, right, bottom }, c = 4) {
  const width = right - left,
    height = bottom - top,
    data = new Uint8ClampedArray(width * height * c)
  for (let y = top; y < bottom; y++) {
    const j = (y * p.width + left) * c
    data.set(p.data.subarray(j, j + width * c), (y - top) * width * c)
  }
  return { left, top, width, height, data }
}
export function tight(p, c = 4) {
  let left = p.width,
    top = p.height,
    right = 0,
    bottom = 0
  for (let y = 0, i = c - 1; y < p.height; y++)
    for (let x = 0; x < p.width; x++, i += c)
      if (p.data[i]) {
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
        top = Math.min(top, y)
        bottom = y + 1
      }
  return right ? crop(p, { left, top, right, bottom }, c) : null
}
function index(p, x, y) {
  const a = x - (p.left || 0),
    b = y - (p.top || 0)
  return a < 0 || b < 0 || a >= p.width || b >= p.height ? -1 : b * p.width + a
}
const maskAt = (m, x, y) => (m ? (m.data[index(m, x, y)] || 0) / 255 : 1)
export function plane(doc, l, masked = true) {
  const p = l.image,
    r = blank(doc)
  if (!p) return r
  for (let y = 0, j = 0; y < p.height; y++) {
    const row = y + (p.top || 0),
      x = p.left || 0,
      i = (row * r.width + x) * 4
    r.data.set(p.data.subarray(j, j + p.width * 4), i)
    j += p.width * 4
    if (masked && l.mask)
      for (let k = 0; k < p.width; k++) r.data[i + 4 * k + 3] *= maskAt(l.mask, k + x, row)
  }
  return r
}
// PSD stores layer opacity in one byte. Quantize before preview as well as export.
const opacity = (l) => Math.round(((l.opacity ?? 100) * 255) / 100) / 255
function blend(mode, b, s) {
  if (mode === 'multiply') return (b * s) / 255
  if (mode === 'screen') return 255 - ((255 - b) * (255 - s)) / 255
  if (mode === 'overlay') return b < 128 ? (2 * b * s) / 255 : 255 - (2 * (255 - b) * (255 - s)) / 255
  if (mode === 'darken') return Math.min(b, s)
  if (mode === 'lighten') return Math.max(b, s)
  if (mode === 'linear dodge') return Math.min(255, b + s)
  return s
}
export function composite(doc, only) {
  const out = blank(doc),
    d = out.data
  let base
  for (const l of doc.layers) {
    if (only && !only.has(l.id)) continue
    if (!l.clip) base = l
    if (l.visible === false || !l.image || !base || base.visible === false || !base.image) continue
    const p = l.image,
      s = p.data
    for (let y = 0, j = 0; y < p.height; y++) {
      const v = y + (p.top || 0)
      let k = 4 * (v * doc.width + (p.left || 0))
      for (let x = 0; x < p.width; x++, j += 4, k += 4) {
        if (!s[j + 3]) continue
        const u = x + (p.left || 0)
        let a = (s[j + 3] / 255) * maskAt(l.mask, u, v) * opacity(l)
        if (l.clip)
          a *=
            ((base.image.data[4 * index(base.image, u, v) + 3] || 0) / 255) *
            maskAt(base.mask, u, v) *
            opacity(base)
        if (a <= 0) continue
        const old = d[k + 3] / 255,
          total = a + old * (1 - a)
        for (let c = 0; c < 3; c++) {
          const b = d[k + c],
            t = s[j + c]
          d[k + c] = ((1 - a) * old * b + a * ((1 - old) * t + old * blend(l.blend, b, t))) / total
        }
        d[k + 3] = 255 * total
      }
    }
  }
  return out
}
export function diff(a, b, asImage = false) {
  const out = asImage ? blank(a) : null
  let count = 0,
    peak = 0,
    left = a.width,
    top = a.height,
    right = 0,
    bottom = 0
  for (let y = 0, k = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++, k += 4) {
      let d = Math.abs(a.data[k + 3] - b.data[k + 3])
      if (a.data[k + 3] || b.data[k + 3])
        for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.data[k + c] - b.data[k + c]))
      if (d) {
        count++
        peak = Math.max(peak, d)
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
        top = Math.min(top, y)
        bottom = y + 1
        if (out) out.data.set([255, 255 - d, 65, 255], k)
      }
    }
  return { count, peak, box: count ? { left, top, right, bottom } : null, ...(out ? { image: out } : {}) }
}
export const png = (p) => PNG.sync.write({ width: p.width, height: p.height, data: Buffer.from(p.data) })
const imageData = ({ width, height, data }) => ({ width, height, data })
function maskImage(m) {
  const image = blank(m)
  for (let k = 0; k < m.data.length; k++) {
    const i = 4 * k
    image.data[i] = image.data[i + 1] = image.data[i + 2] = m.data[k]
    image.data[i + 3] = 255
  }
  return { ...bounds(m), defaultColor: 0, imageData: image }
}
export async function deliver(doc, file) {
  bootPSD()
  const render = composite(doc)
  let pixels = doc.width * doc.height
  for (const l of doc.layers) for (const p of [l.image, l.mask]) if (p) pixels += p.width * p.height
  demand(pixels <= 90 * 1024 ** 2, 'EXPORT_BUDGET')
  const children = []
  let group,
    groupName,
    groupId = 50000
  for (const l of doc.layers) {
    if (l.group !== groupName) {
      groupName = l.group
      if (groupName) {
        group = { id: groupId++, name: groupName, opened: false, blendMode: 'pass through', children: [] }
        children.push(group)
      }
    }
    const item = {
      id: l.id,
      name: l.name,
      hidden: l.visible === false,
      opacity: opacity(l),
      blendMode: l.blend ?? 'normal',
      clipping: !!l.clip,
      ...(l.locked ? { protected: { all: true } } : {}),
      ...(l.image ? { ...bounds(l.image), imageData: imageData(l.image) } : {}),
      ...(l.mask ? { mask: maskImage(l.mask) } : {}),
    }
    ;(l.group ? group.children : children).push(item)
  }
  // Keep the original source hidden and a fresh editable top layer selected.
  const id = 60000
  children.push({ id, name: 'Hand paint · 手修', opacity: 1, blendMode: 'normal' })
  const imageResources = { layerSelectionIds: [id], layerState: doc.layers.length + 2 * (groupId - 50000) }
  if (process.platform === 'win32') {
    const icc = await readFile(
      join(process.env.SystemRoot, 'System32/spool/drivers/color/sRGB Color Space Profile.icm')
    )
    demand(hash(icc) === profileHash, 'PROFILE_MISMATCH')
    imageResources.iccProfile = icc
  }
  const bytes = writePsdBuffer(
    { ...render, imageData: render, children, imageResources },
    { noBackground: true, generateThumbnail: false }
  )
  demand(bytes.length <= fileLimit, 'FILE_LIMIT')
  const check = readPsd(bytes, { useImageData: true, skipThumbnail: true, skipLinkedFilesData: true })
  demand(
    diff(render, check.imageData).count === 0 && check.imageResources.layerSelectionIds[0] === id,
    'EXPORT_COMPOSITE'
  )
  const written = check.children.flatMap((l) => l.children ?? [l])
  demand(written.length === doc.layers.length + 1 && written.at(-1).id === id, 'EXPORT_LAYERS')
  for (const [i, l] of doc.layers.entries()) {
    const saved = written[i]
    demand(
      saved.name === l.name &&
        saved.id === l.id &&
        !!saved.hidden === (l.visible === false) &&
        !!saved.clipping === !!l.clip &&
        !!saved.mask === !!l.mask,
      'EXPORT_STRUCTURE'
    )
    if (l.image)
      demand(
        saved.left === (l.image.left || 0) &&
          saved.top === (l.image.top || 0) &&
          diff(l.image, saved.imageData).count === 0,
        'EXPORT_PIXELS'
      )
    if (l.mask)
      demand(
        l.mask.data.every((v, k) => v === saved.mask.imageData.data[k * 4]),
        'EXPORT_MASK'
      )
  }
  await writeFile(file, bytes, { flag: 'wx', flush: true })
  demand(hash(await readFile(file)) === hash(bytes), 'EXPORT_STORAGE')
  return {
    render,
    sha: hash(bytes),
    layers: written.length,
    groups: groupId - 50000,
    active: id,
    icc: imageResources.iccProfile ? profileHash : null,
  }
}
