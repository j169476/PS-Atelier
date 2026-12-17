// One synthetic calibration mark per shared slot. Retain the authenticated
// intent even on success. It is the exclusive claim and cannot be replayed.
import { z } from 'zod'
import { workKey, ensure, ReadError } from '../core/contracts.mjs'
import { paintJournal } from './journal.mjs'
import { inspectTrial, boundedCall } from './alternate.mjs'
import { local } from './store.mjs'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const intent = z.strictObject({
  slot: workKey,
  project: workKey,
  copy: workKey,
  before: digest,
  after: digest,
})
const receipt = intent.extend({ ticket: digest, history: z.literal(1), outcome: z.literal('committed') })

export function trialCommit({ dir, secret, plan, peer, ms = 1000 }) {
  const spec = intent.parse(plan)
  ensure(spec.before !== spec.after, 'INVALID_ARGUMENT')
  const journal = paintJournal({ dir, secret, store: { projectId: spec.project }, pair: 'trial' })
  function check() {
    ensure(inspectTrial(peer.catalog).stamp, 'UNSUPPORTED_TOOL')
    ensure(peer.projectId === spec.project && peer.snapshot.key === spec.copy, 'STALE_BINDING')
  }
  async function prove(ticket, response) {
    const r = receipt.parse(response)
    ensure(JSON.stringify(r) === JSON.stringify({ ...spec, ticket, history: 1, outcome: 'committed' }))
    check()
    ensure(peer.snapshot.version === spec.after, 'UNKNOWN')
    await journal.finish(spec.slot, ticket, { outcome: 'committed', digest: spec.after })
    return 'committed'
  }
  async function lookup() {
    await local(dir)
    const old = await journal.lookup(spec.slot)
    if (!old) return null
    ensure(
      old.copy === spec.copy && old.before === spec.before && old.after === spec.after,
      'REQUEST_CONFLICT'
    )
    return old
  }
  return {
    async dispatch() {
      const prior = await lookup()
      if (prior) throw new ReadError(prior.result ? 'REQUEST_CONFLICT' : 'UNKNOWN')
      check()
      ensure(peer.snapshot.version === spec.before, 'STALE_REVISION')
      let ticket
      try {
        ticket = await journal.begin(spec.slot, spec)
      } catch (e) {
        if (e.code === 'EEXIST') throw new ReadError('BUSY')
        throw e
      }
      try {
        check()
        ensure(peer.snapshot.version === spec.before)
        const r = await boundedCall(peer, 'mark', { ...spec, ticket }, ms)
        return await prove(ticket, r)
      } catch {
        throw new ReadError('UNKNOWN')
      }
    },
    async reconcile() {
      const old = await lookup()
      if (!old) return 'unused'
      if (old.result) return old.result.outcome
      try {
        check()
        const r = await boundedCall(
          peer,
          'result',
          { slot: spec.slot, copy: spec.copy, ticket: old.ticket },
          ms
        )
        return await prove(old.ticket, r)
      } catch {
        throw new ReadError('UNKNOWN')
      }
    },
  }
}
