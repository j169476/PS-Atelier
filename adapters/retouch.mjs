import { join } from 'node:path'
import { writeFile, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import nacl from 'tweetnacl'
import { ensure, ReadError, rect } from '../core/contracts.mjs'
import { local, readSmall } from './store.mjs'
import { proofCodec } from './retouch-proof.mjs'
import { fingerprint, documentPSD, checkRevision, layerFor } from './retouch-psd.mjs'
import { sign } from './retouch-store.mjs'

const binding = { projectId: z.string().max(64), sessionId: z.uuid() }
const revision = z.string().regex(/^[0-9a-f]{128}$/)
const action = z.enum(['warm-lights', 'bend-tip'])
const job = { action, requestId: z.uuid() }
const schema = {
  ps_capabilities: ['Get connection and fixed study scope.', {}],
  ps_inspect: ['Inspect verified saved versions, next edit and reserved jobs.', binding],
  ps_preview: [
    'Preview a saved composite or one of three approved layers. Max 65536 pixels.',
    { ...binding, revision, layer: z.int().positive().optional(), bounds: rect },
  ],
  ps_plan: [
    'Plan the next preconfigured light or tip edit on an isolated copy.',
    { ...binding, ...job, expectedRevision: revision },
  ],
  ps_apply: [
    'Consume one short-lived plan once. On interruption query ps_job.',
    { ...binding, ...job, planId: z.uuid() },
  ],
  ps_job: [
    'Reconcile an exact request ID and operation from the authenticated checkpoint. Never repeats a write.',
    { ...binding, ...job },
  ],
  ps_verify: [
    'Verify all layers, paths and changed pixels against a predeclared operation.',
    { ...binding, action, before: revision, after: revision },
  ],
}
const inputs = Object.fromEntries(
  Object.entries(schema).map(([name, [, fields]]) => [name, z.strictObject(fields)])
)
export const retouchTools = Object.entries(inputs).map(([name, input]) => ({
  name,
  description: schema[name][0],
  inputSchema: z.toJSONSchema(input, { target: 'draft-7' }),
}))
const nameOf = (stage) => (stage === 1 ? 'warm-lights' : 'bend-tip')
const missing = async (p) => {
  try {
    await lstat(p)
    return false
  } catch (e) {
    if (e.code === 'ENOENT') return true
    throw e
  }
}
const digestRGB = (im) => {
  const rgb = Buffer.alloc(im.width * im.height * 3)
  for (let i = 0, j = 0; i < im.data.length; i += 4) {
    rgb[j++] = im.data[i]
    rgb[j++] = im.data[i + 1]
    rgb[j++] = im.data[i + 2]
  }
  return fingerprint(rgb)
}
const targetsFor = (program, stage) => (stage === 1 ? program.targets.slice(0, 2) : program.targets.slice(2))
export function retouchLedger({ id, secret, peer, dir, data, store }) {
  const codec = proofCodec(nacl, secret, peer, id)
  const file = (stage, suffix) => join(data, 'Atelier-' + id.slice(7) + '-' + stage + '.' + suffix)
  const path = (stage) => join(dir, 'intent-' + stage + '.json')
  const ticket = (body) => sign(secret, { id, body })
  async function reserve(stage, requestId, before) {
    const intent = { stage, requestId, before }
    const record = { ...intent, ticket: ticket(intent) }
    await local(dir)
    try {
      await writeFile(path(stage), JSON.stringify(record), { flag: 'wx', flush: true })
    } catch (e) {
      throw new ReadError(e.code === 'EEXIST' ? 'REQUEST_CONFLICT' : 'UNKNOWN')
    }
    return record
  }
  async function load() {
    const base = await store.readBaseline()
    const versions = [{ revision: store.program.source, doc: documentPSD(base) }]
    await local(data)
    for (const stage of [1, 2]) {
      const previous = versions.at(-1)
      if (await missing(path(stage))) {
        if (
          !(await missing(file(stage, 'bin'))) ||
          !(await missing(file(stage, 'psd'))) ||
          !(await missing(file('work-' + stage, 'psd'))) ||
          (stage === 1 &&
            (!(await missing(path(2))) ||
              !(await missing(file(2, 'psd'))) ||
              !(await missing(file(2, 'bin'))) ||
              !(await missing(file('work-2', 'psd')))))
        )
          return { versions, frozen: true }
        break
      }
      let requestId
      try {
        const intent = JSON.parse(await readSmall(path(stage), 1024))
        requestId = z.uuid().parse(intent.requestId)
        ensure(
          !versions.some((v) => v.requestId === requestId) &&
            intent.stage === stage &&
            intent.before === previous.revision &&
            intent.ticket === ticket({ stage, requestId, before: previous.revision })
        )
        const proof = codec.open(await readSmall(file(stage, 'bin'), 4096))
        ensure(
          proof.stage === stage &&
            proof.before === previous.revision &&
            proof.ticket === intent.ticket &&
            proof.requestId === requestId &&
            proof.start !== proof.end &&
            proof.undo === (stage === 2)
        )
        const bytes = await readSmall(file(stage, 'psd'), 64 * 1024 * 1024)
        ensure(fingerprint(bytes) === proof.after)
        const doc = documentPSD(bytes)
        ensure(proof.first === digestRGB(previous.doc.imageData) && proof.final === digestRGB(doc.imageData))
        const report = checkRevision(previous.doc, doc, targetsFor(store.program, stage))
        versions.push({
          revision: proof.after,
          doc,
          action: nameOf(stage),
          requestId,
          report,
          document: proof.document,
          undo: proof.undo,
        })
      } catch (e) {
        if (process.env.DEBUG_ATELIER) console.error('Unconfirmed checkpoint', stage, e)
        return { versions, frozen: true, pending: { requestId, action: nameOf(stage) } }
      }
    }
    return { versions, frozen: false }
  }
  return { reserve, load }
}
function preview(doc, layer, b, program, encode) {
  const w = b.right - b.left,
    h = b.bottom - b.top
  ensure(
    w > 0 && h > 0 && b.right <= doc.width && b.bottom <= doc.height && w * h <= 65536,
    'REGION_REQUIRED'
  )
  let l = { left: 0, top: 0, right: doc.width, bottom: doc.height, imageData: doc.imageData }
  if (layer !== undefined) {
    const t = program.targets.find((t) => t.id === layer)
    ensure(t, 'INVALID_LAYER')
    l = layerFor(doc, t)
  }
  const data = Buffer.alloc(4 * w * h)
  for (let y = Math.max(b.top, l.top); y < Math.min(l.bottom, b.bottom); y++)
    for (let x = Math.max(b.left, l.left); x < Math.min(l.right, b.right); x++) {
      const j = 4 * ((y - l.top) * l.imageData.width + x - l.left)
      data.set(l.imageData.data.subarray(j, j + 4), 4 * ((y - b.top) * w + x - b.left))
    }
  return encode(data, w, h)
}
export function retouchProtocol(options, bridge, encode, ledger = retouchLedger(options)) {
  const {
    id: projectId,
    pixels,
    store: { program },
  } = options
  let plan,
    busy = false
  async function call(name, raw, signal) {
    const ok = (value, image) => ({
      data: { status: 'ok', backend: 'retouch', projectId, sessionId: bridge.sessionId, ...value },
      image,
    })
    const error = (code) => ({
      data: { status: 'error', backend: 'retouch', code, message: new ReadError(code).message },
    })
    const parsed = Object.hasOwn(inputs, name) && inputs[name].safeParse(raw)
    if (!parsed?.success) return error('INVALID_ARGUMENT')
    const a = parsed.data
    if (busy) return error('BUSY')
    busy = true
    try {
      const bound = () =>
        ensure(a.projectId === projectId && a.sessionId === bridge.sessionId, 'STALE_BINDING')
      const caps = name === 'ps_capabilities'
      if (!caps) bound()
      const { versions, frozen, pending } = await ledger.load()
      if (!caps) bound()
      const current = versions.at(-1),
        stage = versions.length
      const next = stage <= 2 && !frozen ? nameOf(stage) : null
      const { available, version, transport } = await bridge.status()
      const writeEnabled = available && !!next
      if (caps)
        return ok({
          available,
          writeEnabled,
          hostVersion: version,
          transport: { ...transport, writeEnabled, frozen },
          disconnectTest: program.disconnect,
          pixels,
          scope: 'saved grouped Live study, isolated copies only',
          operations: action.options,
        })
      bound()
      if (name === 'ps_inspect')
        return ok({
          writeEnabled,
          frozen,
          pending,
          next,
          revision: current.revision,
          versions: versions.map(({ doc, report, ...rest }) => rest),
          targets: program.targets.map(({ file, hash, ...t }) => t),
        })
      if (name === 'ps_job') {
        const v = versions.find((v) => v.requestId === a.requestId)
        if (!v && pending?.requestId === a.requestId)
          throw new ReadError(pending.action === a.action ? 'UNKNOWN' : 'REQUEST_CONFLICT')
        ensure(v, frozen && !pending?.requestId ? 'UNKNOWN' : 'JOB_MISSING')
        ensure(v.action === a.action, 'REQUEST_CONFLICT')
        return ok({
          state: 'committed',
          revision: v.revision,
          requestId: a.requestId,
          undo: v.undo,
          document: v.document,
        })
      }
      if (name === 'ps_verify') {
        const i = versions.findIndex((v) => v.action === a.action)
        ensure(
          i > 0 && versions[i - 1].revision === a.before && versions[i].revision === a.after,
          'CHECKPOINT_INVALID'
        )
        return ok(versions[i].report)
      }
      if (name === 'ps_preview') {
        ensure(pixels === 'region', 'PIXELS_DISABLED')
        const v = versions.find((v) => v.revision === a.revision)
        ensure(v, 'STALE_REVISION')
        return ok(
          { bounds: a.bounds, revision: v.revision, layer: a.layer },
          preview(v.doc, a.layer, a.bounds, program, encode)
        )
      }
      ensure(!frozen, 'UNKNOWN')
      ensure(!versions.some((v) => v.requestId === a.requestId), 'REQUEST_CONFLICT')
      ensure(a.action === next, 'STALE_REVISION')
      ensure(available, 'UNAVAILABLE')
      if (name === 'ps_plan') {
        ensure(a.expectedRevision === current.revision, 'STALE_REVISION')
        plan = {
          sessionId: a.sessionId,
          requestId: a.requestId,
          action: a.action,
          before: current.revision,
          planId: randomUUID(),
          expires: Date.now() + 60000,
        }
        return ok({
          ...plan,
          targets: targetsFor(program, stage).map((t) => ({ id: t.id, region: t.region })),
          newDocument: true,
        })
      }
      ensure(
        name === 'ps_apply' &&
          plan &&
          plan.planId === a.planId &&
          plan.requestId === a.requestId &&
          plan.action === a.action &&
          plan.sessionId === a.sessionId &&
          plan.before === current.revision &&
          Date.now() < plan.expires,
        'PLAN_EXPIRED'
      )
      plan = undefined
      bound()
      ensure(!signal?.aborted, 'CANCELLED')
      const record = await ledger.reserve(stage, a.requestId, current.revision)
      try {
        const reply = await bridge.retouch({ op: 'retouch', ...record }, signal, a.sessionId)
        const confirmed = (await ledger.load()).versions[stage]
        ensure(
          confirmed?.requestId === a.requestId &&
            reply.requestId === a.requestId &&
            reply.stage === stage &&
            reply.after === confirmed.revision
        )
        return ok({ state: 'committed', revision: confirmed.revision, requestId: a.requestId })
      } catch {
        return error('UNKNOWN')
      }
    } catch (e) {
      return error(e instanceof ReadError ? e.code : 'UNVERIFIED')
    } finally {
      busy = false
    }
  }
  return { tools: retouchTools, call }
}
