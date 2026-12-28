// Immutable revisions. Inputs are enrolled locally or scoped by folio-files.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import {
  readFile,
  writeFile,
  mkdir,
  open,
  rename,
  readdir,
  copyFile,
  stat,
  realpath,
  rm,
} from 'node:fs/promises'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { join, dirname, resolve, extname, basename } from 'node:path'
import { PNG } from 'pngjs'
import { readPsd, initializeCanvas } from 'ag-psd'
import { z } from 'zod'
import { local, readSmall } from './store.mjs'
import { runtime } from './identity.mjs'
import { demand } from '../core/studio.mjs'

export const uid = z.uuid()
export const stamp = z.string().regex(/^[a-f0-9]{64}$/)
export const hash = (b) => createHash('sha256').update(b).digest('hex')
export const label = z
  .string()
  .min(1)
  .max(72)
  .regex(/^[^\\/\u0000-\u001f]+$/)
export const root = join(runtime, 'folios')
export const fileLimit = 768 * 1024 ** 2
const put = (path, data) => writeFile(path, data, { flag: 'wx', flush: true, mode: 0o600 })
export async function digestFile(path) {
  await local(path)
  const s = await stat(path)
  demand(s.isFile() && s.size <= fileLimit, 'FILE_LIMIT')
  const h = createHash('sha256')
  for await (const c of createReadStream(path)) h.update(c)
  return h.digest('hex')
}
export function bootPSD() {
  initializeCanvas(
    () => {
      throw Error('NO_CANVAS')
    },
    (width, height) => {
      demand(width * height <= 36 * 1024 ** 2, 'CANVAS_LIMIT')
      return { width, height, data: new Uint8ClampedArray(width * height * 4) }
    }
  )
}
export async function scanPSD(path, pixels = false) {
  const handle = await open(path, 'r')
  const b = Buffer.alloc(26)
  try {
    await handle.read(b, 0, 26, 0)
    demand((await handle.stat()).size <= fileLimit, 'FILE_LIMIT')
  } finally {
    await handle.close()
  }
  const width = b.readUInt32BE(18),
    height = b.readUInt32BE(14)
  demand(
    b.toString('ascii', 0, 4) === '8BPS' &&
      b.readUInt16BE(4) === 1 &&
      b.readUInt16BE(22) === 8 &&
      b.readUInt16BE(24) === 3 &&
      width &&
      height &&
      width <= 8192 &&
      height <= 8192 &&
      width * height <= 32 * 1024 ** 2,
    'UNSUPPORTED_PSD'
  )
  bootPSD()
  const doc = readPsd(await readFile(path), {
    skipThumbnail: true,
    skipCompositeImageData: !pixels,
    skipLayerImageData: true,
    skipLinkedFilesData: true,
    useImageData: true,
    logMissingFeatures: false,
  })
  const layers = []
  function walk(ls, parent = null) {
    for (const l of ls || []) {
      const id = layers.length + 1
      demand(id < 4097, 'LAYER_LIMIT')
      layers.push({
        id,
        psId: l.id,
        parent,
        name: (l.name || '').slice(0, 120),
        kind: l.children
          ? 'group'
          : l.adjustment
            ? 'adjustment'
            : l.placedLayer
              ? 'smart'
              : l.text
                ? 'text'
                : 'pixel',
        clip: !!l.clipping,
        mask: !!l.mask,
        visible: !l.hidden,
        opacity: l.opacity,
        blend: l.blendMode,
      })
      if (l.children) walk(l.children, id)
    }
  }
  walk(doc.children)
  return { width, height, layers, ...(pixels ? { imageData: doc.imageData } : {}) }
}
export function pngImage(bytes) {
  demand(bytes.length > 32 && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes[24] === 8, 'PNG_REQUIRED')
  const w = bytes.readUInt32BE(16),
    h = bytes.readUInt32BE(20)
  demand(w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 12 * 1024 ** 2, 'CANVAS_LIMIT')
  const { width, height, data } = PNG.sync.read(bytes)
  return { width, height, data: new Uint8ClampedArray(data) }
}
const partition = z
  .array(
    z.strictObject({
      file: z.string().regex(/^[a-zA-Z0-9_-]{1,120}\.gray$/),
      name: label,
      group: label.optional(),
    })
  )
  .min(1)
  .max(255)
export const baseFor = (id, base = root) => join(base, uid.parse(id))
export async function asset(dir, h) {
  const bytes = await readSmall(join(dir, stamp.parse(h) + '.blob'), 10 * 1024 ** 2)
  demand(hash(bytes) === h, 'CORRUPT_ASSET')
  return bytes
}
async function saveBlob(dir, bytes) {
  const id = hash(bytes)
  try {
    await put(join(dir, id + '.blob'), bytes)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    await asset(dir, id)
  }
  return id
}
// A plane stores an origin, dimensions and independently compressed 256 px tiles.
export async function encodePlane(dir, p, c = 4) {
  if (!p || p.tiles) return p
  const { left = 0, top = 0, width: w, height: h, data } = p,
    tiles = []
  demand(data.length === w * h * c, 'INVALID_PLANE')
  for (let y = 0; y < h; y += 256)
    for (let x = 0; x < w; x += 256) {
      const a = Math.min(256, w - x),
        b = Math.min(256, h - y)
      const bytes = Buffer.alloc(a * b * c)
      for (let k = 0; k < b; k++)
        bytes.set(data.subarray(((y + k) * w + x) * c, ((y + k) * w + x + a) * c), k * a * c)
      tiles.push([x, y, await saveBlob(dir, deflateRawSync(bytes, { level: 3 }))])
    }
  return { left, top, width: w, height: h, tiles }
}
export async function decodePlane(dir, p, c = 4) {
  if (!p || p.data) return p
  const { left, top, width: w, height: h, tiles } = p
  demand(w > 0 && h > 0 && w * h <= 12 * 1024 ** 2, 'INVALID_PLANE')
  const data = new Uint8ClampedArray(w * h * c)
  for (const [x, y, key] of tiles) {
    const a = Math.min(256, w - x),
      b = Math.min(256, h - y)
    const bytes = inflateRawSync(await asset(dir, key), { maxOutputLength: a * b * c })
    demand(bytes.length === a * b * c, 'CORRUPT_ASSET')
    for (let k = 0; k < b; k++) data.set(bytes.subarray(k * a * c, (k + 1) * a * c), ((k + y) * w + x) * c)
  }
  return { left, top, width: w, height: h, data }
}
export async function persist(dir, doc) {
  if (doc.kind === 'native') return doc
  const layers = []
  for (const l of doc.layers)
    layers.push({ ...l, image: await encodePlane(dir, l.image), mask: await encodePlane(dir, l.mask, 1) })
  return { ...doc, layers }
}
export async function materialize(dir, doc) {
  if (doc.kind === 'native') return doc
  const layers = []
  for (const l of doc.layers)
    layers.push({ ...l, image: await decodePlane(dir, l.image), mask: await decodePlane(dir, l.mask, 1) })
  return { ...doc, layers }
}
export async function register(file, options = {}) {
  const { base = root, atlas, sha } = options
  const path = await realpath(resolve(file)),
    digest = await digestFile(path)
  if (sha) demand(digest === sha, 'STALE_SOURCE')
  const projectId = randomUUID(),
    dir = baseFor(projectId, base)
  await mkdir(base, { recursive: true })
  await local(base)
  await mkdir(dir)
  try {
    await local(dir)
    const result = await enrollCopy(dir, path, projectId, digest, atlas)
    await options.beforeCommit?.()
    return result
  } catch (error) {
    // Only this invocation's unpublished UUID folder can be removed.
    await local(dir)
    await rm(dir, { recursive: true })
    throw error
  }
}
async function enrollCopy(dir, path, projectId, digest, atlas) {
  let doc
  if (extname(path).toLowerCase() === '.psd') {
    demand(!atlas, 'PNG_REQUIRED')
    const target = join(dir, digest + '.psd')
    await copyFile(path, target, constants.COPYFILE_EXCL)
    demand((await digestFile(target)) === digest, 'STALE_SOURCE')
    doc = { kind: 'native', file: digest, ...(await scanPSD(target)) }
  } else {
    const bytes = await readSmall(path, 80 * 1024 ** 2)
    demand(hash(bytes) === digest, 'STALE_SOURCE')
    const img = pngImage(bytes)
    doc = {
      width: img.width,
      height: img.height,
      kind: 'raster',
      layers: [{ id: 1, name: 'Source', origin: 'source', locked: true, image: img }],
    }
    if (atlas) {
      const p = await realpath(resolve(atlas))
      const rows = partition.parse(JSON.parse(await readSmall(p, 512 * 1024)))
      const n = img.width * img.height
      demand(rows.length * n <= 400 * 1024 ** 2, 'ATLAS_LIMIT')
      const labels = new Uint8Array(n)
      for (const [i, row] of rows.entries()) {
        const mask = await readSmall(join(dirname(p), row.file), n)
        demand(mask.length === n, 'MASK_SIZE')
        let count = 0
        for (let j = 0; j < n; j++)
          if (mask[j]) {
            demand(mask[j] === 255 && !labels[j], 'MASK_OVERLAP')
            labels[j] = i + 1
            count++
          }
        demand(count > 0 && i < 255, 'MASK_EMPTY')
      }
      demand(!labels.includes(0), 'MASK_GAP')
      doc.atlas = {
        key: await saveBlob(dir, deflateRawSync(labels)),
        rows: rows.map(({ name, group }) => ({ name, group })),
      }
    }
  }
  const rev = await publish(dir, null, {
    projectId,
    source: digest,
    sourceName: basename(path),
    requestId: randomUUID(),
    doc: await persist(dir, doc),
  })
  return {
    projectId,
    revision: rev.revision,
    source: digest,
    kind: doc.kind,
    width: doc.width,
    height: doc.height,
    layers: doc.layers.length,
    parts: doc.atlas?.rows.length,
  }
}
const record = (dir, n) => join(dir, 'step-' + String(n).padStart(7, '0') + '.rev')
export async function history(dir) {
  const files = (await readdir(dir)).filter((x) => /^step-\d{7}\.rev$/.test(x)).sort()
  demand(files.length && files.length < 100000, 'INVALID_PROJECT')
  return files.length - 1
}
export async function readStep(dir, n) {
  const bytes = await readSmall(join(record(dir, n), 'record.json'), 16 * 1024 ** 2)
  const { revision, ...value } = JSON.parse(bytes)
  demand(value.step === n && hash(JSON.stringify(value)) === revision, 'CORRUPT_STEP')
  return { ...value, revision }
}
export async function head(dir) {
  return readStep(dir, await history(dir))
}
export async function publish(dir, parent, change) {
  const step = parent ? parent.step + 1 : 0
  const value = { step, parent: parent?.revision, ...change }
  const revision = hash(JSON.stringify(value))
  const dest = record(dir, step),
    tmp = join(dir, randomUUID() + '.tmp')
  const bytes = JSON.stringify({ ...value, revision })
  demand(Buffer.byteLength(bytes) <= 16 * 1024 ** 2, 'RECORD_LIMIT')
  await mkdir(tmp)
  await put(join(tmp, 'record.json'), bytes)
  // Rename a nonempty directory atomically. A published revision cannot be replaced.
  try {
    await rename(tmp, dest)
  } catch (e) {
    if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code)) throw Error('STALE_REVISION')
    throw e
  }
  return readStep(dir, step)
}
export async function sourceFile(dir, doc) {
  const file = join(dir, stamp.parse(doc.file) + '.psd')
  demand((await digestFile(file)) === doc.file, 'CORRUPT_ASSET')
  return file
}
export async function stageHand(id, file, revision, sha, base = root) {
  const dir = baseFor(id, base),
    current = await head(dir)
  demand(current.revision === stamp.parse(revision), 'STALE_REVISION')
  const path = await realpath(resolve(file))
  demand((await digestFile(path)) === stamp.parse(sha), 'STALE_SOURCE')
  const token = randomUUID(),
    dest = join(dir, token + '.psd')
  await copyFile(path, dest, constants.COPYFILE_EXCL)
  demand((await digestFile(dest)) === sha, 'STALE_SOURCE')
  const meta = await scanPSD(dest)
  demand(meta.width === current.doc.width && meta.height === current.doc.height, 'WRONG_CANVAS')
  await put(join(dir, token + '.hand'), JSON.stringify({ revision, sha }))
  return { token, sha, layers: meta.layers.length }
}
export async function takeHand(dir, token, revision) {
  const { revision: old, sha } = JSON.parse(await readSmall(join(dir, uid.parse(token) + '.hand'), 256))
  demand(old === revision, 'MANUAL_CONFLICT')
  const path = join(dir, token + '.psd')
  demand((await digestFile(path)) === sha, 'STALE_SOURCE')
  const dest = join(dir, sha + '.psd')
  try {
    await copyFile(path, dest, constants.COPYFILE_EXCL)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  demand((await digestFile(dest)) === sha, 'STALE_SOURCE')
  return { kind: 'native', file: sha, ...(await scanPSD(dest)) }
}
export async function fork(dir, from, base = root) {
  const projectId = randomUUID(),
    dest = baseFor(projectId, base),
    doc = from.doc
  await mkdir(dest, { recursive: true })
  if (doc.kind === 'native') {
    await copyFile(await sourceFile(dir, doc), join(dest, doc.file + '.psd'), constants.COPYFILE_EXCL)
    await sourceFile(dest, doc)
  } else {
    if (doc.atlas) await saveBlob(dest, await asset(dir, doc.atlas.key))
    for (const l of doc.layers)
      for (const p of [l.image, l.mask])
        if (p) for (const [, , key] of p.tiles) await saveBlob(dest, await asset(dir, key))
    await materialize(dest, doc)
  }
  const r = await publish(dest, null, {
    projectId,
    source: from.source,
    sourceName: from.sourceName,
    requestId: randomUUID(),
    forkedFrom: from.revision,
    doc,
  })
  return { projectId, revision: r.revision }
}
