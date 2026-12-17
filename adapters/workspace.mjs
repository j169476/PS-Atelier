import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readPsd, initializeCanvas } from 'ag-psd'
import { z } from 'zod'
import { ensure, ReadError, workKey } from '../core/contracts.mjs'
import { checkpointStore } from './checkpoints.mjs'
import { paintJournal, reportJob } from './journal.mjs'
import { local, readSmall } from './store.mjs'

const sha = (data) => createHash('sha256').update(data).digest('hex')
const save = (path, data) => writeFile(path, data, { flag: 'wx', flush: true })
const refused = [
  'BRUSH_STATE',
  'BRUSH_MISSING',
  'BRUSH_AMBIGUOUS',
  'STALE_ASSET',
  'PLAN_EXPIRED',
  'INACTIVE',
  'BUSY',
  'PROTECTED',
  'STALE_BINDING',
  'STALE_REVISION',
  'UNSUPPORTED_CONTENT',
  'WORK_EXISTS',
  'ACCESS_DENIED',
]
const completion = z.union([
  z.strictObject({ outcome: z.enum(['committed', 'rolledBack']), verified: z.literal(true) }),
  z.strictObject({ confirmed: z.literal(true) }),
  z.strictObject({ rejected: z.enum(refused) }),
])
const max = 32 * 1024 * 1024
async function absent(path) {
  try {
    await lstat(path)
  } catch (e) {
    if (e.code === 'ENOENT') return true
    throw e
  }
  return false
}
const record = z.strictObject({
  key: workKey,
  origin: z.enum(['new', 'copy']),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  projectId: z.string(),
  pair: z.string(),
  restore: z
    .strictObject({
      workKey,
      checkpointId: workKey,
      layers: z.int().min(1).max(26),
      retained: z.int().min(1).max(8).optional(),
      tag: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional(),
})

// The only possible input files are the pinned fixture and PSD files created by this pairing.
export function checkPsd(bytes, origin, extra = 0) {
  ensure(Number.isInteger(extra) && extra >= 0 && extra <= 8, 'UNSUPPORTED_CONTENT')
  const psd = readPsd(bytes, { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true })
  ensure(
    psd.width === 1024 && psd.height === 1024 && psd.bitsPerChannel === 8 && psd.colorMode === 3,
    'UNSUPPORTED_CONTENT'
  )
  // A background-only Photoshop PSD can omit the layer table. Verify the
  // entire white composite as well as the host-side background count.
  const layers = psd.children ?? []
  ensure(
    !psd.linkedFiles?.length &&
      !psd.artboards &&
      (origin === 'copy'
        ? layers.length === 18 + extra
        : origin === 'new' &&
          (extra ? layers.length === 1 + extra : layers.length <= 1 && psd.channels === 3)) &&
      layers.every(
        (l) => !l.placedLayer && !l.children && !l.artboard && !l.adjustment && !l.vectorMask && !l.mask
      ),
    'UNSUPPORTED_CONTENT'
  )
  if (origin === 'new' && extra === 0) {
    initializeCanvas(
      () => {
        throw Error('Unexpected canvas')
      },
      (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
    )
    const { imageData } = readPsd(bytes, {
      skipLayerImageData: true,
      skipThumbnail: true,
      useImageData: true,
    })
    ensure(
      imageData?.data.length === 1024 * 1024 * 4 && imageData.data.every((v) => v === 255),
      'UNSUPPORTED_CONTENT'
    )
  }
  return psd
}

export async function workspace({ dir, data, store, pair, secret }) {
  const journal = paintJournal({ dir, store, pair, secret })
  let unresolved = []
  const roots = async () => {
    await local(dir)
    await local(data)
    ensure((await lstat(dir)).isDirectory() && (await lstat(data)).isDirectory(), 'ACCESS_DENIED')
  }
  const paths = (key) => {
    ensure(workKey.safeParse(key).success, 'INVALID_ARGUMENT')
    const folder = join(dir, 'work-' + key)
    return {
      folder,
      master: join(data, 'atelier-' + key + '.psd'),
      marker: join(folder, 'created.json'),
      initial: join(folder, 'initial.psd'),
    }
  }
  const versions = checkpointStore({ pair, secret, store, data, paths, checkPsd, save, absent })
  let frozen = false,
    running = false
  async function refresh() {
    await roots()
    const files = new Set(await readdir(dir))
    frozen = true
    unresolved = []
    for (const name of files) {
      if (name.startsWith('done-') && !files.has('job-' + name.slice(5))) return
      if (name.startsWith('job-')) {
        const id = name.slice(4, -5)
        try {
          if (!name.endsWith('.json') || !workKey.safeParse(id).success) return
          if (!(await journal.lookup(id))?.result) unresolved.push(id)
        } catch {
          return
        }
        continue
      }
      if (!name.startsWith('begin-')) continue
      const end = 'end-' + name.slice(6)
      if (!files.has(end)) return
      try {
        completion.parse(JSON.parse(await readSmall(join(dir, end), 256)))
      } catch {
        return
      }
    }
    frozen = unresolved.length > 0
  }
  await refresh()
  async function verify(key) {
    return (await describe(key)).origin
  }
  async function describe(key) {
    const { folder, master, marker, initial } = paths(key)
    try {
      await roots()
      ensure(!(await absent(folder)), 'WORK_MISSING')
      await local(folder)
      const saved = record.parse(JSON.parse(await readSmall(marker, 2048)))
      ensure(saved.key === key && saved.projectId === store.projectId && saved.pair === pair, 'STALE_BINDING')
      const bytes = await readSmall(master, max)
      ensure(
        sha(bytes) === saved.sha256 && sha(await readSmall(initial, max)) === saved.sha256,
        'STALE_REVISION'
      )
      checkPsd(bytes, saved.origin, versions.verifyRestore(saved))
      return saved
    } catch (e) {
      if (e instanceof ReadError && e.code !== 'UNVERIFIED') throw e
      throw new ReadError('ACCESS_DENIED')
    }
  }
  async function checkDocs(docs) {
    for (const d of docs)
      if (d.work) {
        ensure(
          d.name === 'atelier-' + d.work.key + '.psd' && (await verify(d.work.key)) === d.work.origin,
          'STALE_BINDING'
        )
      }
    return docs
  }
  // Every dispatch gets a durable start. An unmatched start freezes subsequent
  // changes across reconnects and process restarts. It never resends the request.
  async function execute({ action, workKey: key, sessionId, ...binding }, invoke, signal) {
    ensure(!running, 'BUSY')
    running = true
    let pending = false
    try {
      ensure(!signal?.aborted, 'CANCELLED')
      const { folder, master, marker, initial } = paths(key)
      await refresh()
      ensure(!frozen, 'UNKNOWN')
      const baseline = await store.readBaseline()
      const fresh = action === 'new' || action === 'copy'
      const source = fresh ? null : await describe(key)
      const origin = fresh ? action : source.origin
      const restoredLayers = source?.restore ? versions.verifyRestore(source) : 0
      const restoredPaths = source?.restore?.retained ?? 0
      if (action === 'copy') checkPsd(baseline, 'copy')
      if (fresh) {
        ensure((await absent(folder)) && (await absent(master)), 'WORK_EXISTS')
        await mkdir(folder)
        await local(folder)
      }
      const token = randomUUID() + '.json'
      const end = join(dir, 'end-' + token)
      ensure(!signal?.aborted, 'CANCELLED')
      await save(join(dir, 'begin-' + token), JSON.stringify({ action, key, origin }))
      pending = frozen = true
      let docs
      try {
        docs = await invoke(
          {
            op: 'document',
            action,
            workKey: key,
            origin,
            ...(restoredLayers ? { restoredLayers } : {}),
            ...(restoredPaths ? { restoredPaths } : {}),
            ...binding,
          },
          sessionId
        )
      } catch (e) {
        // A cancelled transport may already have delivered the command.
        if (e instanceof ReadError && refused.includes(e.code)) {
          await save(end, JSON.stringify({ rejected: e.code }))
          pending = frozen = false
        }
        throw e
      }
      await roots()
      await local(folder)
      await store.readBaseline()
      const work = docs.filter((d) => d.work)
      if (action === 'close') {
        ensure(!work.length)
        await verify(key)
      } else {
        ensure(
          work.length === 1 &&
            work[0].work.key === key &&
            work[0].work.origin === origin &&
            work[0].work.paths === (origin === 'copy' ? 4 : 0) + restoredPaths &&
            work[0].layers.length === (origin === 'copy' ? 18 : 1) + restoredLayers &&
            (work[0].work.restoredLayers ?? 0) === restoredLayers
        )
        if (fresh) {
          const bytes = await readSmall(master, max)
          checkPsd(bytes, origin)
          await save(initial, bytes)
          await save(
            marker,
            JSON.stringify({ key, origin, sha256: sha(bytes), projectId: store.projectId, pair })
          )
        }
        await checkDocs(docs)
      }
      await save(end, JSON.stringify({ confirmed: true }))
      pending = frozen = false
      return docs
    } catch (e) {
      if (pending) throw new ReadError('UNKNOWN')
      if (e instanceof ReadError) throw e
      throw new ReadError('ACCESS_DENIED')
    } finally {
      running = false
    }
  }
  async function job({ requestId, digest, action, sessionId }, invoke, signal, validate) {
    ensure(workKey.safeParse(requestId).success, 'INVALID_ARGUMENT')
    ensure(!signal?.aborted, 'CANCELLED')
    let entry
    try {
      entry = await journal.lookup(requestId)
    } catch (e) {
      frozen = true
      throw e
    }
    if (!entry) {
      if (!(await absent(join(dir, 'begin-' + requestId + '.json'))))
        throw new ReadError(digest ? 'REQUEST_CONFLICT' : 'UNKNOWN')
      if (digest) return null
      throw new ReadError('JOB_MISSING')
    }
    if (digest) ensure(entry.digest === digest, 'REQUEST_CONFLICT')
    const report = () => reportJob(requestId, entry, frozen)
    if (action === 'source') {
      ensure(entry.guard?.outline?.version === 1 && entry.result?.outcome === 'committed', 'OUTLINE_SOURCE')
      try {
        const bytes = await readSmall(join(dir, 'outline-' + requestId + '.json'), 32768)
        ensure(sha(bytes) === entry.operationsDigest, 'OUTLINE_SOURCE')
        return { ...report(), operations: JSON.parse(bytes.toString()) }
      } catch {
        throw new ReadError('OUTLINE_SOURCE')
      }
    }
    if (action !== 'reconcile' || entry.result?.outcome === 'rejected') return report()
    ensure(!running, 'BUSY')
    running = true
    try {
      await store.readBaseline()
      await verify(entry.key)
      const proof = await invoke(
        { op: 'reconcile', requestId, workKey: entry.key, ticket: entry.ticket },
        sessionId
      )
      ensure(proof?.ticket === entry.ticket, 'UNKNOWN')
      const live = validate(proof, entry.guard)
      await store.readBaseline()
      await verify(entry.key)
      const outcome = live.rollback ? 'rolledBack' : 'committed'
      if (!entry.result) {
        await journal.finish(requestId, entry.ticket, {
          outcome,
          code: live.code,
          paintedPixels: live.paintedPixels,
          reconciled: true,
        })
        entry.result = (await journal.lookup(requestId)).result
        await refresh()
      }
      ensure(entry.result.outcome === outcome && entry.result.code === live.code, 'UNKNOWN')
      return { ...report(), ...live, liveVerified: true }
    } catch (e) {
      if (!entry.result) throw new ReadError('UNKNOWN')
      throw e instanceof ReadError ? e : new ReadError('UNVERIFIED')
    } finally {
      running = false
    }
  }
  async function paint({ sessionId, requestId, digest, guard, pixels, ...args }, invoke, signal, validate) {
    ensure(!running, 'BUSY')
    running = true
    let pending = false
    try {
      ensure(workKey.safeParse(requestId).success, 'INVALID_ARGUMENT')
      await refresh()
      ensure(!frozen, 'UNKNOWN')
      ensure(
        (await absent(join(dir, 'begin-' + requestId + '.json'))) &&
          (await absent(join(dir, 'end-' + requestId + '.json'))),
        'REQUEST_CONFLICT'
      )
      await verify(args.workKey)
      await store.readBaseline()
      ensure(!signal?.aborted, 'CANCELLED')
      ensure(Date.now() < args.expiresAt, 'PLAN_EXPIRED')
      // Bind the editable recipe to the signed operation digest. Keep names
      // and coordinates out of status reports and the recovery journal.
      if (guard?.outline)
        await save(join(dir, 'outline-' + requestId + '.json'), JSON.stringify(args.operations))
      const ticket = await journal.begin(requestId, {
        key: args.workKey,
        digest,
        guard,
        pixels,
        fills: args.operations.length - 1,
        operationsDigest: sha(JSON.stringify(args.operations)),
      })
      pending = frozen = true
      unresolved = [requestId]
      let proof
      try {
        if (signal?.aborted) {
          await journal.finish(requestId, ticket, {
            outcome: 'rejected',
            code: 'CANCELLED',
            reconciled: false,
          })
          pending = frozen = false
          unresolved = []
          throw new ReadError('CANCELLED')
        }
        proof = await invoke({ op: 'paint', ...args, requestId, ticket }, sessionId)
      } catch (e) {
        if (
          e instanceof ReadError &&
          (refused.includes(e.code) || (e.code === 'CANCELLED' && e.notStarted))
        ) {
          await journal.finish(requestId, ticket, { outcome: 'rejected', code: e.code, reconciled: false })
          pending = frozen = false
          unresolved = []
        }
        throw e
      }
      await store.readBaseline()
      await verify(args.workKey)
      ensure(proof?.ticket === ticket)
      const result = validate(proof)
      await journal.finish(requestId, ticket, {
        outcome: result.rollback ? 'rolledBack' : 'committed',
        code: result.code,
        paintedPixels: result.paintedPixels,
        reconciled: false,
      })
      pending = frozen = false
      unresolved = []
      return result
    } catch (e) {
      if (pending) throw new ReadError('UNKNOWN')
      if (e instanceof ReadError) throw e
      throw new ReadError('ACCESS_DENIED')
    } finally {
      running = false
    }
  }
  async function checkpoint(args, invoke, signal) {
    ensure(!running, 'BUSY')
    running = true
    try {
      const { action, workKey: key, checkpointId, restoreKey, offset } = args
      await roots()
      ensure(!signal?.aborted, 'CANCELLED')
      if (action === 'list') return await versions.list(key, offset)
      if (action === 'verify') return await versions.verify(key, checkpointId)
      await refresh()
      ensure(!frozen, 'UNKNOWN')
      await store.readBaseline()
      if (action === 'restore') {
        const result = await versions.restore(key, checkpointId, restoreKey, signal)
        await describe(restoreKey)
        return result
      }
      ensure(action === 'create', 'INVALID_ARGUMENT')
      return await versions.create(args, invoke, signal, describe)
    } catch (e) {
      if (e instanceof ReadError) throw e
      throw new ReadError('CHECKPOINT_FAILED')
    } finally {
      running = false
    }
  }
  return {
    execute,
    async exportSource(key, checkpointId) {
      await roots()
      await store.readBaseline()
      return versions.exportSource(key, checkpointId)
    },
    async comparison(args, signal) {
      ensure(!running, 'BUSY')
      running = true
      try {
        await roots()
        ensure(!signal?.aborted, 'CANCELLED')
        return await versions.comparison(args, signal)
      } finally {
        running = false
      }
    },
    checkpoint,
    paint,
    job,
    get unresolved() {
      return [...unresolved]
    },
    verify,
    checkDocs,
    get frozen() {
      return frozen
    },
  }
}
