// Only for bounded, previously verified sRGB studies. Preserve the master
// byte for byte. Encode the checked Photoshop composite, never flatten a tab.
import { createHash, createHmac } from 'node:crypto'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { initializeCanvas, readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { canvasFits } from '../core/drawing/canvas.mjs'
import { ensure } from '../core/contracts.mjs'
import { readSmall, local } from './store.mjs'
import { join } from 'node:path'

export const sha = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex')
export const seal = (secret, kind, value) =>
  createHmac('sha256', secret)
    .update('Atelier export v1/' + kind + '/')
    .update(JSON.stringify(value))
    .digest('hex')
export const maxBytes = 128 * 1024 * 1024
export const profileName = 'sRGB IEC61966-2.1'
export const profileHash = '2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e'
const tag = Buffer.from('sRGB IEC61966-2.1\0\0', 'ascii')
export function colorPNG(im, profile) {
  const plain = PNG.sync.write(
    { width: im.width, height: im.height, data: Buffer.from(im.data) },
    { colorType: im.data.some((v, i) => i % 4 === 3 && v !== 255) ? 6 : 2 }
  )
  const compressed = deflateSync(profile)
  const chunk = Buffer.alloc(12 + tag.length + compressed.length)
  chunk.writeUInt32BE(chunk.length - 12)
  chunk.write('iCCP', 4)
  tag.copy(chunk, 8)
  compressed.copy(chunk, 8 + tag.length)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([plain.subarray(0, 33), chunk, plain.subarray(33)])
}
export function verifyPNG(bytes, im, profile) {
  const size = bytes.readUInt32BE(33)
  ensure(bytes.toString('ascii', 37, 41) === 'iCCP' && size > tag.length && size <= 16384)
  ensure(
    bytes.subarray(41, 41 + tag.length).equals(tag) &&
      bytes.readUInt32BE(41 + size) === crc32(bytes.subarray(37, 41 + size))
  )
  ensure(inflateSync(bytes.subarray(41 + tag.length, 41 + size), { maxOutputLength: 16384 }).equals(profile))
  const decoded = PNG.sync.read(bytes)
  ensure(
    decoded.width === im.width && decoded.height === im.height && decoded.data.equals(Buffer.from(im.data))
  )
}
export function exportLayers(children, hiddenParent = false) {
  const shape = children
    .map((l) => ({
      name: l.name,
      hidden: !!l.hidden,
      ...(l.children ? { children: exportLayers(l.children, hiddenParent || !!l.hidden) } : {}),
    }))
    .reverse()
  for (const l of shape) {
    if (/^(?:\d+[\s·_-]*)?(?:(?:guides?|review|sketch)(?:\b|_)|起稿|辅助线|对照标记)/i.test(l.name))
      ensure(hiddenParent || l.hidden, 'PROTECTED')
  }
  return shape
}
export function decodeEdition(bytes) {
  ensure(
    bytes.length >= 26 &&
      bytes.length <= maxBytes &&
      bytes.toString('ascii', 0, 4) === '8BPS' &&
      bytes.readUInt16BE(4) === 1 &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3,
    'UNSUPPORTED_CONTENT'
  )
  const width = bytes.readUInt32BE(18),
    height = bytes.readUInt32BE(14)
  ensure(canvasFits(width, height))
  initializeCanvas(
    () => {
      throw Error('Unexpected canvas')
    },
    (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
  )
  const doc = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  const im = doc.imageData,
    icc = Buffer.from(doc.imageResources?.iccProfile ?? [])
  ensure(
    sha(icc) === profileHash &&
      im?.data.length === 4 * width * height &&
      !doc.linkedFiles?.length &&
      !doc.artboards,
    'UNSUPPORTED_CONTENT'
  )
  const rgb = Buffer.alloc(width * height * 3)
  for (let i = 0, j = 0; i < im.data.length; i += 4) {
    ensure(im.data[i + 3] === 255, 'UNSUPPORTED_CONTENT')
    rgb[j++] = im.data[i]
    rgb[j++] = im.data[i + 1]
    rgb[j++] = im.data[i + 2]
  }
  const tree = exportLayers(doc.children)
  const groups = tree.filter((l) => l.children)
  const layers = tree.flatMap((l) => l.children ?? [l])
  ensure(
    layers.length > 0 && layers.length <= 65 && groups.length <= 16 && layers.every((l) => !l.children),
    'UNSUPPORTED_CONTENT'
  )
  const png = colorPNG(im, icc)
  verifyPNG(png, im, icc)
  const program = {
    source: sha(bytes),
    png: sha(png),
    composite: sha(rgb, 'sha512'),
    width,
    height,
    tree,
    groups: groups.length,
    layers: layers.length,
    excluded: tree.filter((g) => g.hidden).map((g) => g.name),
    paths: (doc.imageResources?.savedPaths ?? []).length,
  }
  return { program, png }
}
export async function editionStore(dir, info) {
  const program = JSON.parse(await readSmall(join(dir, 'edition.json'), 65536))
  const readBaseline = async () => {
    await local(dir)
    const bytes = await readSmall(join(dir, 'source.psd'), maxBytes)
    ensure(sha(bytes) === program.source, 'STALE_BINDING')
    return bytes
  }
  return { projectId: info.id, program, readBaseline }
}
