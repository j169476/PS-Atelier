import { createHash, createHmac } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { initializeCanvas, readPsd } from 'ag-psd'
import { ensure, ReadError, workKey } from '../core/contracts.mjs'
import { verificationFrame } from './verification.mjs'
import { local, readSmall } from './store.mjs'

const digest = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex')
const max = 32 * 1024 * 1024
const baseLayers = (origin) => (origin === 'copy' ? 18 : 1)
const invalid = () => new ReadError('CHECKPOINT_INVALID')
const id = (value) => ensure(workKey.safeParse(value).success, 'INVALID_ARGUMENT')
const pixelDigest = (layer) => (layer.imageData ? digest(layer.imageData.data) : null)
const layerSignature = (l) => [
  l.name,
  l.left,
  l.top,
  l.right,
  l.bottom,
  !!l.hidden,
  l.opacity,
  l.blendMode,
  !!l.text,
  pixelDigest(l),
]

// Decode only bounded, flat, 8-bit calibration work. Check protected layer
// content independently of the host before publishing any version.
export function inspectPsd(bytes, origin, layers, checkPsd, forComparison = false) {
  const extra = layers - baseLayers(origin)
  ensure(Number.isInteger(extra) && extra >= 0 && extra <= 8, 'UNSUPPORTED_CONTENT')
  const metadata = checkPsd(bytes, origin, extra)
  ensure(
    (metadata.children ?? []).every(
      (l) =>
        l.left >= 0 &&
        l.top >= 0 &&
        l.right <= 1024 &&
        l.bottom <= 1024 &&
        l.right >= l.left &&
        l.bottom >= l.top
    ),
    'UNSUPPORTED_CONTENT'
  )
  initializeCanvas(
    () => {
      throw invalid()
    },
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  )
  const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true })
  const rgba = psd.imageData?.data
  ensure(rgba?.length === 4194304, 'UNSUPPORTED_CONTENT')
  const stack = psd.children ?? []
  const signatures = stack.map(layerSignature)
  return {
    extra,
    ...(forComparison ? { frame: verificationFrame(psd) } : {}),
    signatures,
    savedPaths: (psd.imageResources?.savedPaths ?? []).map((p) => [
      p.name,
      p.paths,
      p.fillStartsWithAllPixels,
    ]),
    composite: digest(rgba, 'sha512'),
    layerDigest: digest(JSON.stringify(signatures)),
    sha256: digest(bytes),
  }
}

export function checkpointStore({ pair, secret, store, data, paths, checkPsd, save, absent }) {
  const sign = (kind, body) => {
    ensure(secret?.length === 32, 'ACCESS_DENIED')
    return createHmac('sha256', secret)
      .update(JSON.stringify(['atelier-checkpoint-v1', pair, store.projectId, kind, body]))
      .digest('hex')
  }
  const location = (key, checkpointId) => {
    id(key)
    id(checkpointId)
    const dir = join(paths(key).folder, 'checkpoint-' + checkpointId)
    return { dir, image: join(dir, 'image.psd'), complete: join(dir, 'complete.json') }
  }
  const verifyRestore = (record) => {
    if (!record.restore) return 0
    const { restore, ...body } = record
    const { tag, ...source } = restore
    ensure(tag === sign('restore', { ...body, source }), 'STALE_BINDING')
    return source.layers - baseLayers(record.origin)
  }
  async function read(key, checkpointId, decode = true, forComparison = false) {
    try {
      const { dir, image, complete } = location(key, checkpointId)
      await local(paths(key).folder)
      await local(dir)
      const { body, tag } = JSON.parse(await readSmall(complete, 4096))
      ensure(tag === sign('complete', body) && body.workKey === key && body.checkpointId === checkpointId)
      const bytes = await readSmall(image, max)
      ensure(digest(bytes) === body.sha256)
      if (decode) {
        const info = inspectPsd(bytes, body.origin, body.layers, checkPsd, forComparison)
        ensure(
          info.composite === body.composite &&
            info.layerDigest === body.layerDigest &&
            info.savedPaths.length === body.paths
        )
        if (body.pathDigest) ensure(digest(JSON.stringify(info.savedPaths)) === body.pathDigest)
        if (forComparison) return { body, frame: info.frame }
      }
      return { body, bytes }
    } catch {
      throw invalid()
    }
  }
  async function comparison({ workKey: key, before, after }, signal) {
    const first = await read(key, before, true, true)
    ensure(!signal?.aborted, 'CANCELLED')
    const last = await read(key, after, true, true)
    const a = first.body,
      b = last.body
    ensure(a.version < b.version, 'INVALID_ARGUMENT')
    ensure(
      a.baseDigest === b.baseDigest &&
        a.origin === b.origin &&
        a.profile === b.profile &&
        a.depth === b.depth,
      'CHECKPOINT_INVALID'
    )
    return { before: first.frame, after: last.frame, versions: [a.version, b.version] }
  }
  async function list(key, offset = 0) {
    const root = paths(key).folder
    ensure(!(await absent(root)), 'WORK_MISSING')
    await local(root)
    const versions = []
    let incomplete = 0
    for (const name of await readdir(root)) {
      if (!name.startsWith('checkpoint-')) continue
      try {
        versions.push((await read(key, name.slice(11), false)).body)
      } catch {
        incomplete++
      }
    }
    versions.sort((a, b) => b.version - a.version)
    return {
      workKey: key,
      versions: versions.slice(offset, offset + 20),
      incomplete,
      total: versions.length,
      nextOffset: versions.length > offset + 20 ? offset + 20 : null,
    }
  }
  async function create(args, invoke, signal, verifyWork) {
    const { workKey: key, checkpointId, version, sessionId, origin, layers, paths: pathCount } = args
    const { dir, image, complete } = location(key, checkpointId)
    const original = await verifyWork(key)
    const retained = pathCount - (origin === 'copy' ? 4 : 0)
    const priorPaths = original.restore?.retained ?? 0
    const priorLayers = original.restore?.layers ?? baseLayers(origin)
    ensure(
      original.origin === origin &&
        Number.isInteger(retained) &&
        retained >= priorPaths &&
        retained - priorPaths <= layers - priorLayers,
      'STALE_BINDING'
    )
    ensure(await absent(dir), 'WORK_EXISTS')
    const stage = join(data, 'stage-' + checkpointId + '.psd')
    ensure(await absent(stage), 'WORK_EXISTS')
    const previous = await list(key)
    const sequence = (previous.versions[0]?.version ?? 0) + 1
    const check = () => ensure(!signal?.aborted, 'CANCELLED')
    const send = async (phase, extra = {}) => {
      check()
      const reply = await invoke(
        { op: 'checkpoint', phase, checkpointId, workKey: key, version, key: args.key, ...extra },
        sessionId
      )
      ensure(reply?.phase === phase && reply.checkpointId === checkpointId, 'CHECKPOINT_FAILED')
      return reply.composite
    }
    check()
    await mkdir(dir)
    await local(dir)
    const live = await send('save')
    const bytes = await readSmall(stage, max)
    const info = inspectPsd(bytes, origin, layers, checkPsd)
    ensure(info.composite === live, 'CHECKPOINT_FAILED')
    const base = await readSmall(paths(key).initial, max)
    ensure(digest(base) === original.sha256, 'STALE_REVISION')
    const before = inspectPsd(base, origin, original.restore?.layers ?? baseLayers(origin), checkPsd)
    ensure(
      before.savedPaths.length === (origin === 'copy' ? 4 : 0) + priorPaths &&
        info.savedPaths.length === pathCount,
      'CHECKPOINT_FAILED'
    )
    const protectedPaths = info.savedPaths.slice(0, before.savedPaths.length)
    ensure(JSON.stringify(protectedPaths) === JSON.stringify(before.savedPaths), 'CHECKPOINT_FAILED')
    const prefix = info.signatures.slice(0, before.signatures.length)
    ensure(JSON.stringify(prefix) === JSON.stringify(before.signatures), 'CHECKPOINT_FAILED')
    await save(image, bytes)
    ensure(digest(await readSmall(image, max)) === info.sha256, 'CHECKPOINT_FAILED')
    const reopened = await send('reopen', { digest: digest(bytes, 'sha512') })
    ensure(reopened === live, 'CHECKPOINT_FAILED')
    await verifyWork(key)
    await store.readBaseline()
    await local(dir)
    ensure(
      digest(await readSmall(image, max)) === info.sha256 &&
        digest(await readSmall(stage, max)) === info.sha256,
      'CHECKPOINT_FAILED'
    )
    const body = {
      workKey: key,
      checkpointId,
      version: sequence,
      created: Date.now(),
      origin,
      layers,
      paths: pathCount,
      profile: 'sRGB IEC61966-2.1',
      depth: 8,
      width: 1024,
      height: 1024,
      externalLinks: 0,
      sha256: info.sha256,
      layerDigest: info.layerDigest,
      pathDigest: digest(JSON.stringify(info.savedPaths)),
      composite: live,
      baseDigest: original.sha256,
      checks: [
        'layered-psd',
        'protected-layers',
        'ps-reopen',
        'paths',
        'profile',
        'composite',
        'source-unchanged',
      ],
    }
    check()
    await save(complete, JSON.stringify({ body, tag: sign('complete', body) }))
    return { checkpoint: (await read(key, checkpointId, false)).body, verified: true }
  }
  async function restore(key, checkpointId, restoreKey, signal) {
    id(restoreKey)
    ensure(restoreKey !== key, 'INVALID_ARGUMENT')
    const { body, bytes } = await read(key, checkpointId)
    const { folder, master, marker, initial } = paths(restoreKey)
    ensure((await absent(folder)) && (await absent(master)), 'WORK_EXISTS')
    ensure(!signal?.aborted, 'CANCELLED')
    await mkdir(folder)
    await local(folder)
    await save(initial, bytes)
    await save(master, bytes)
    ensure(
      digest(await readSmall(master, max)) === body.sha256 &&
        digest(await readSmall(initial, max)) === body.sha256,
      'CHECKPOINT_FAILED'
    )
    const record = {
      key: restoreKey,
      origin: body.origin,
      sha256: body.sha256,
      projectId: store.projectId,
      pair,
    }
    const retained = body.paths - (body.origin === 'copy' ? 4 : 0)
    const source = { workKey: key, checkpointId, layers: body.layers, ...(retained ? { retained } : {}) }
    const tag = sign('restore', { ...record, source })
    ensure(!signal?.aborted, 'CANCELLED')
    await save(marker, JSON.stringify({ ...record, restore: { ...source, tag } }))
    return { checkpoint: body, workKey: restoreKey, verified: true, opened: false, sourceUnchanged: true }
  }
  return {
    create,
    restore,
    list,
    verifyRestore,
    exportSource: async (key, checkpointId) => (await read(key, checkpointId)).bytes,
    comparison,
    verify: async (key, checkpointId) => ({
      checkpoint: (await read(key, checkpointId)).body,
      verified: true,
    }),
  }
}
