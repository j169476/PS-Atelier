import { createHmac } from 'node:crypto'
import { lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensure, ReadError, workKey } from '../core/contracts.mjs'
import { readSmall } from './store.mjs'

// Only authenticated summaries are persisted. A ticket identifies a single
// immutable intent, independently of the short-lived WebSocket message ID.
export function paintJournal({ dir, store, pair, secret }) {
  const path = (kind, id) => {
    ensure(workKey.safeParse(id).success, 'INVALID_ARGUMENT')
    return join(dir, kind + '-' + id + '.json')
  }
  const sign = (kind, id, body) => {
    ensure(secret?.length === 32, 'ACCESS_DENIED')
    return createHmac('sha256', secret)
      .update(JSON.stringify(['atelier-jobs-v1', store.projectId, pair, kind, id, body]))
      .digest('hex')
  }
  async function save(kind, id, body) {
    const ticket = sign(kind, id, body)
    await writeFile(path(kind, id), JSON.stringify({ ticket, body }), { flag: 'wx', flush: true })
    return ticket
  }
  async function read(kind, id) {
    const file = path(kind, id)
    try {
      await lstat(file)
    } catch (e) {
      if (e.code === 'ENOENT') return null
      throw e
    }
    const entry = JSON.parse(await readSmall(file, 4096))
    ensure(entry.ticket === sign(kind, id, entry.body), 'UNKNOWN')
    return entry
  }
  async function lookup(id) {
    try {
      const intent = await read('job', id)
      const done = await read('done', id)
      if (!intent && !done) return null
      ensure(intent && (!done || done.body.intent === intent.ticket), 'UNKNOWN')
      return { ticket: intent.ticket, ...intent.body, result: done?.body }
    } catch {
      throw new ReadError('UNKNOWN')
    }
  }
  return {
    lookup,
    async begin(id, body) {
      ensure(!(await lookup(id)), 'REQUEST_CONFLICT')
      return save('job', id, { ...body, started: Date.now() })
    },
    finish: (id, intent, body) => save('done', id, { ...body, intent, finished: Date.now() }),
  }
}

// Do not leak paths, names, paint data, old session refs or internal tickets.
export function reportJob(requestId, job, frozen) {
  const r = job.result
  const outcome = r?.outcome ?? 'unknown'
  return {
    requestId,
    workKey: job.key,
    outcome,
    frozen,
    verified: !!r && outcome !== 'rejected',
    started: job.started,
    ...(r
      ? { finished: r.finished, ...(r.code ? { code: r.code } : {}), reconciled: r.reconciled }
      : { appliedOps: null }),
    ...(job.guard
      ? {
          lastVerifiedBefore: {
            batches: job.guard.batches,
            structureDigest: job.guard.state,
            saved: job.guard.batches === 0,
          },
        }
      : {}),
    ...(outcome === 'committed'
      ? {
          pixels: job.pixels,
          ...(job.guard?.retainedPaths !== undefined
            ? {
                pixelCount: 'upperBound',
                paintedPixels: r.paintedPixels,
                retainedPaths: job.guard.retainedPaths,
                appliedOps: [
                  'layer.create',
                  job.guard.stroke ? 'brush.stroke' : job.guard.outline ? 'path.stroke' : 'path.fill',
                ],
                ...(job.guard.outline ? { outline: job.guard.outline } : {}),
                ...(job.guard.stroke ? { stroke: job.guard.stroke } : {}),
              }
            : { appliedOps: ['layer.create', ...Array(job.fills).fill('pixel.fillRect')] }),
          saved: false,
        }
      : {}),
    ...(outcome === 'rolledBack' ? { rollback: true } : {}),
  }
}
