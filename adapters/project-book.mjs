import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { initializeCanvas, readPsd } from 'ag-psd'
import { local, readSmall } from './store.mjs'
import { sha, seal, maxBytes, profileHash } from './edition.mjs'
import { canvasFits } from '../core/drawing/canvas.mjs'
import { demand } from '../core/studio.mjs'
import { workKey } from '../core/contracts.mjs'

export const put = (file, bytes) => writeFile(file, bytes, { flag: 'wx', flush: true })
export const uuid = (s) => workKey.parse(s)
export const exists = async (file) => {
  try {
    await lstat(file)
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw e
  }
}
export const json = async (file) => JSON.parse(await readSmall(file, 4 * 1024 * 1024))
export function planeHash(data) {
  const t = Buffer.from(data)
  for (let i = 0; i < t.length; i += 4) if (!t[i + 3]) t.fill(0, i, i + 3)
  return sha(t)
}
export function imageBook(bytes) {
  demand(
    Buffer.isBuffer(bytes) &&
      bytes.length >= 26 &&
      bytes.length <= maxBytes &&
      bytes.toString('ascii', 0, 4) === '8BPS' &&
      bytes.readUInt16BE(4) === 1 &&
      bytes.readUInt16BE(22) === 8 &&
      bytes.readUInt16BE(24) === 3 &&
      canvasFits(bytes.readUInt32BE(18), bytes.readUInt32BE(14)),
    'UNSUPPORTED_DOCUMENT'
  )
  initializeCanvas(
    () => {
      throw Error('CANVAS')
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  )
  const d = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  const { width, height, imageResources: r, imageData } = d
  demand(
    r?.iccProfile &&
      sha(r.iccProfile) === profileHash &&
      !d.artboards &&
      (d.linkedFiles ?? []).every(
        (f) =>
          !f.linkedFile &&
          f.data?.length &&
          f.data.length <= maxBytes &&
          Buffer.from(f.data.subarray(0, 4)).toString() === '8BPS'
      ) &&
      imageData?.data.length === width * height * 4,
    'UNSUPPORTED_DOCUMENT'
  )
  const layers = [],
    planes = new Map()
  function walk(items, parent = null, locked = false, level = 0) {
    demand(level <= 6, 'TOO_DEEP')
    for (const l of items) {
      const { id, name, left, top, right, bottom } = l
      demand(Number.isSafeInteger(id) && !planes.has(id) && layers.length < 180, 'INVALID_LAYER')
      const kind = l.children
        ? 'group'
        : l.placedLayer
          ? 'smart'
          : l.vectorMask
            ? 'shape'
            : l.vectorFill
              ? 'fill'
              : l.text
                ? 'text'
                : l.adjustment
                  ? 'adjustment'
                  : 'pixel'
      const box = { left, top, right, bottom },
        data = l.imageData?.data
      const protectedLayer =
        locked || !!(l.protected && Object.values(l.protected).some(Boolean)) || !!l.effects
      const row = {
        id,
        name,
        kind,
        parent,
        hidden: !!l.hidden,
        opacity: l.opacity,
        blend: l.blendMode,
        clip: !!l.clipping,
        protected: protectedLayer,
        box,
        hash: data ? planeHash(data) : null,
        mask: l.mask?.imageData ? sha(l.mask.imageData.data) : null,
      }
      if (l.mask) row.maskMeta = sha(JSON.stringify({ ...l.mask, imageData: undefined }))
      if (l.effects || l.adjustment || l.text)
        row.attributes = sha(JSON.stringify([l.effects, l.adjustment, l.text]))
      if (l.vectorFill) row.fill = sha(JSON.stringify(l.vectorFill))
      if (l.vectorMask) row.shape = sha(JSON.stringify(l.vectorMask))
      if (l.placedLayer) {
        const file = d.linkedFiles?.find((f) => f.id === l.placedLayer.id)
        demand(file?.data, 'UNSUPPORTED_DOCUMENT')
        row.smart = l.placedLayer.filter?.list?.length ?? 0
        row.embedded = sha(file.data)
        row.settings = sha(JSON.stringify([l.placedLayer.filter, l.placedLayer.transform]))
      }
      layers.push(row)
      planes.set(id, { box, data, row, layer: l })
      if (l.children) walk(l.children, id, protectedLayer || !!l.hidden, level + 1)
    }
  }
  demand(d.children?.length, 'LAYERED_PSD_REQUIRED')
  walk(d.children)
  const paths = r.savedPaths ?? []
  demand(paths.length <= 64 && new Set(paths.map((p) => p.name)).size === paths.length, 'AMBIGUOUS_PATH')
  return {
    size: { width, height },
    dpi: r.resolutionInfo?.horizontalResolution ?? 72,
    source: sha(bytes),
    paths,
    layers,
    planes,
    profile: r.iccProfile,
    imageData,
  }
}
export const sheet = z
  .strictObject({
    width: z.int().min(64).max(4096),
    height: z.int().min(64).max(4096),
    dpi: z.int().min(36).max(600),
    transparent: z.boolean(),
  })
  .refine((s) => canvasFits(s.width, s.height))
export async function createBook(options, definition, bytes) {
  const { dir, secret, id } = options
  await local(dir)
  const projectId = randomUUID()
  const base = join(dir, 'project-' + projectId)
  let meta
  if (bytes) {
    const doc = imageBook(bytes)
    const writable = z
      .array(z.int().positive())
      .max(48)
      .parse(definition.writable ?? [])
    demand(
      new Set(writable).size === writable.length &&
        writable.every((n) => doc.planes.has(n) && !doc.planes.get(n).row.protected),
      'INVALID_LAYER'
    )
    meta = {
      ...doc.size,
      dpi: doc.dpi,
      transparent: doc.imageData.data.some((v, i) => i % 4 === 3 && v !== 255),
      source: doc.source,
      writable,
    }
  } else meta = { ...sheet.parse(definition), source: null, writable: [] }
  await mkdir(base)
  if (bytes) await put(join(base, 'initial.psd'), bytes)
  const init = { schema: 1, pair: id, projectId, meta }
  await put(join(base, 'project.json'), JSON.stringify({ init, signature: seal(secret, 'registered', init) }))
  return projectId
}
// A recovery branch copies only confirmed versions. Bindings keep their base
// indices, including strokes that predate the fork. Never resend a host job.
export async function forkBook(options, book, n, pin) {
  const head = await book.current()
  demand(Number.isInteger(n) && n >= 0 && n <= head.n, 'INVALID_STEP')
  const from = await book.readStep(n)
  demand(from.source && from.source === pin, 'STALE_REVISION')
  const initial = await book.bytesAt(0)
  const { width, height, dpi, transparent, writable } = book.meta
  const id = await createBook(options, initial ? { writable } : { width, height, dpi, transparent }, initial)
  const copy = await openBook(options, id)
  let prev = await copy.readStep(0)
  for (let i = 1; i <= n; i++) {
    const { n: step, revision, parent, unit, ...details } = await book.readStep(i)
    const bytes = await book.bytesAt(i)
    await copy.reserve(prev, unit, details.source)
    prev = await copy.publish(prev, unit, bytes, { ...details, origin: { step, revision, parent } })
  }
  await copy.save(copy.base, 'fork', { step: n, revision: from.revision, pin })
  return id
}
export async function openBook(options, projectId) {
  const { dir, secret, id } = options
  const base = join(dir, 'project-' + uuid(projectId))
  await local(dir)
  await local(base)
  const { init, signature } = await json(join(base, 'project.json'))
  demand(
    signature === seal(secret, 'registered', init) &&
      init.schema === 1 &&
      init.pair === id &&
      init.projectId === projectId,
    'INVALID_PROJECT'
  )
  const { meta } = init
  const sign = (key, value) => seal(secret, key, { projectId, value })
  const step = (n) => join(base, 'step-' + n)
  async function save(where, key, value) {
    await put(join(where, key + '.json'), JSON.stringify({ value, signature: sign(key, value) }))
  }
  async function load(where, key) {
    await local(where)
    const { value, signature } = await json(join(where, key + '.json'))
    demand(signature === sign(key, value), 'BAD_RECORD')
    return value
  }
  async function readStep(n) {
    if (n === 0) return { n, revision: signature, source: meta.source, bindings: [], writable: meta.writable }
    const record = await load(step(n), 'commit')
    demand(record.n === n && record.revision === sign('revision', record.state), 'BAD_RECORD')
    return { n, revision: record.revision, ...record.state }
  }
  async function bytesAt(n) {
    const r = await readStep(n)
    if (!r.source) return null
    const bytes = await readSmall(n ? join(step(n), 'master.psd') : join(base, 'initial.psd'), maxBytes)
    demand(sha(bytes) === r.source, 'STALE_REVISION')
    return bytes
  }
  async function current() {
    const names = (await readdir(base)).filter((s) => /^step-\d+$/.test(s))
    let head = await readStep(0)
    for (let n = 1; n <= names.length; n++) {
      const where = step(n)
      if (!(await exists(join(where, 'commit.json')))) {
        demand(n === names.length, 'BAD_RECORD')
        return { ...head, frozen: true, pending: await load(where, 'intent').catch(() => null) }
      }
      const r = await readStep(n)
      demand(r.parent === head.revision, 'BAD_RECORD')
      head = r
    }
    return head
  }
  async function reserve(prev, unit, hash) {
    demand(uuid(unit) && !prev.frozen, 'UNKNOWN')
    const claim = join(base, 'request-' + unit)
    await mkdir(claim)
    const n = prev.n + 1
    await mkdir(step(n))
    await save(step(n), 'intent', { unit, parent: prev.revision, hash })
  }
  async function publish(prev, unit, bytes, details) {
    const n = prev.n + 1,
      where = step(n)
    const intent = await load(where, 'intent')
    demand(
      intent.unit === unit && intent.parent === prev.revision && sha(bytes) === details.source,
      'BAD_RECORD'
    )
    await put(join(where, 'master.psd'), bytes)
    demand(sha(await readSmall(join(where, 'master.psd'), maxBytes)) === details.source, 'BAD_RECORD')
    const state = { ...details, parent: prev.revision, unit }
    const revision = sign('revision', state)
    await save(where, 'commit', { n, revision, state })
    return readStep(n)
  }
  return { base, meta, step, current, bytesAt, readStep, reserve, publish, load, save, sign }
}
