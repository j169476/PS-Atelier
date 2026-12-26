import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, unlink } from 'node:fs/promises'
import { z } from 'zod'
import { PNG } from 'pngjs'
import { openBook, imageBook, put } from './project-book.mjs'
import { readSmall, local } from './store.mjs'
import { maxBytes, sha, colorPNG, verifyPNG } from './edition.mjs'
import { prepareEdit, verifyEdit, edit } from './project-edit.mjs'
import { workKey, rect } from '../core/contracts.mjs'
import { boxOK, demand, offset } from '../core/studio.mjs'
import { area, width, height } from '../core/pixels.mjs'
const target = { projectId: workKey, sessionId: workKey, revision: z.string().regex(/^[a-f0-9]{64}$/) }
const inputs = {
  ps_capabilities: ['Get the bound Studio project, latest revision and pending job.', {}],
  ps_inspect: ['Inspect saved layers, protected IDs, registered strokes and paths.', target],
  ps_preview: [
    'Read a saved crop or one proposed layer, up to 256 x 256 pixels.',
    { ...target, box: rect, planId: workKey.optional(), plane: z.int().min(0).max(11).optional() },
  ],
  ps_plan: [
    'Preview scope of a typed edit on a registered copy. No writes.',
    { ...target, requestId: workKey, edit },
  ],
  ps_apply: [
    'Commit the exact plan once as a new layered revision. Never resend after timeout.',
    { ...target, requestId: workKey, planId: workKey },
  ],
  ps_job: ['Query saved result by request ID after reconnect. No writes.', { requestId: workKey }],
  ps_checkpoint: ['Get an immutable version and its parent.', { ...target, step: z.int().min(0) }],
  ps_export: [
    'Export verified layered PSD and sRGB PNG from the saved revision.',
    { ...target, exportId: workKey },
  ],
}
const schemas = Object.fromEntries(
  Object.entries(inputs).map(([name, [, shape]]) => [name, z.strictObject(shape)])
)
const tools = Object.entries(inputs).map(([name, [description]]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(schemas[name], { target: 'draft-7' }),
}))
const ascii = (o) =>
  Buffer.from(
    JSON.stringify(o).replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  )
async function transfer(options, unit, plan, meta) {
  const { data } = options
  await local(data)
  const file = (n) => join(data, 'Studio-' + unit + '-' + n),
    staged = []
  async function stage(n, b) {
    await put(file(n), b)
    staged.push(file(n))
    return sha(b, 'sha512')
  }
  const source = plan.source ? await stage('source.psd', plan.source) : null
  const ops = []
  for (const [i, o] of plan.ops.entries()) {
    const op = { ...o }
    if (o.rgba) op.rgba = await stage(i + '.rgba', o.rgba)
    if (o.gray) op.gray = await stage(i + '.gray', o.gray)
    ops.push(op)
  }
  const spec = ascii({ ...meta, unit, source, ops, undo: plan.e.undo === true })
  demand(spec.length < 48000, 'SPEC_LIMIT')
  const hash = await stage('job.json', spec)
  return { hash, master: file('result.psd'), staged }
}
const copyInfo = (r) => ({
  step: r.n,
  revision: r.revision,
  source: r.source,
  unit: r.unit,
  parent: r.parent,
  change: r.change,
})
export async function studioProtocol(options, bridge, projectId) {
  const book = await openBook(options, projectId)
  let queued,
    busy = false
  async function call(name, input, signal, verifyBrush) {
    let owned = false,
      started = false
    try {
      demand(!busy, 'BUSY')
      owned = busy = true
      demand(Object.hasOwn(schemas, name), 'UNSUPPORTED_TOOL')
      const a = schemas[name].parse(input)
      const status = await bridge.status()
      const head = await book.current(),
        sessionId = bridge.sessionId
      const ok = (value, image) => ({
        data: { status: 'ok', backend: 'project', projectId, sessionId, ...value },
        ...(image ? { image } : {}),
      })
      if (name === 'ps_capabilities')
        return ok({
          ...copyInfo(head),
          available: status.available,
          hostVersion: status.version ?? null,
          reason: status.reason,
          writeEnabled: status.available && !head.frozen,
          frozen: !!head.frozen,
          pending: head.pending?.unit,
          size: book.meta,
          format: 'sRGB8',
          maxPreview: 256,
        })
      if (name === 'ps_job') {
        for (let i = head.n; i > 0; i--) {
          const r = await book.readStep(i)
          if (r.unit === a.requestId) {
            await book.bytesAt(i)
            return ok({ ...copyInfo(r), proof: r.proof, outcome: 'committed' })
          }
        }
        return ok({
          outcome: head.pending?.unit === a.requestId ? 'unknown' : 'missing',
          frozen: !!head.frozen,
        })
      }
      demand(a.projectId === projectId && a.sessionId === sessionId, 'STALE_BINDING')
      demand(head.revision === a.revision, 'STALE_REVISION')
      demand(!signal?.aborted, 'CANCELLED')
      if (name === 'ps_checkpoint') {
        demand(a.step <= head.n, 'INVALID_STEP')
        await book.bytesAt(a.step)
        return ok(copyInfo(await book.readStep(a.step)))
      }
      if (name === 'ps_plan') {
        demand(!head.frozen, 'UNKNOWN')
        const plan = await prepareEdit(book, head, a.edit)
        queued = {
          verifyBrush,
          plan,
          sessionId,
          revision: head.revision,
          planId: randomUUID(),
          requestId: a.requestId,
          expires: Date.now() + 180000,
        }
        return ok({
          planId: queued.planId,
          requestId: a.requestId,
          expires: queued.expires,
          regions: plan.regions,
          affected: plan.ops.map((o) => ({ kind: o.kind, id: o.id, name: o.name, box: o.box })),
          planes: plan.ops
            .filter((o) => o.rgba || o.gray)
            .map((o, i) => ({ plane: i, id: o.id, name: o.name, mask: !!o.gray })),
          digest: sha(JSON.stringify(a.edit)),
        })
      }
      if (a.planId) {
        demand(
          queued &&
            queued.planId === a.planId &&
            queued.sessionId === sessionId &&
            queued.revision === head.revision,
          'STALE_PLAN'
        )
        demand(Date.now() < queued.expires, 'PLAN_EXPIRED')
      }
      if (name === 'ps_apply') {
        demand(!head.frozen, 'UNKNOWN')
        demand(status.available && queued.requestId === a.requestId, 'STALE_BINDING')
        if (queued.verifyBrush) {
          await queued.verifyBrush()
          demand(Date.now() < queued.expires, 'PLAN_EXPIRED')
        }
        const { plan } = queued,
          unit = a.requestId
        queued = null
        await book.bytesAt(head.n)
        const { hash, master, staged } = await transfer(options, unit, plan, book.meta)
        demand(!signal?.aborted && sessionId === bridge.sessionId, 'STALE_BINDING')
        await book.reserve(head, unit, hash)
        started = true
        const proof = await bridge.project({ op: 'project', unit, hash }, signal, sessionId)
        demand(
          proof.unit === unit && proof.phase === 'done' && proof.reopened && (!plan.e.undo || proof.undo),
          'HOST_UNCONFIRMED'
        )
        const bytes = await readSmall(master, maxBytes)
        const after = imageBook(bytes)
        const details = verifyEdit(plan, after, book.meta)
        await book.bytesAt(head.n)
        const r = await book.publish(head, unit, bytes, { ...details, proof, recipe: plan.e })
        // Remove only transport copies we exclusively created for a confirmed job.
        await Promise.allSettled([...staged, master].map((file) => unlink(file)))
        return ok({ ...copyInfo(r), proof, outcome: 'committed' })
      }
      const bytes = await book.bytesAt(head.n)
      const doc = bytes ? imageBook(bytes) : null
      if (name === 'ps_inspect')
        return ok({
          ...copyInfo(head),
          layers: doc?.layers ?? [],
          paths: doc?.paths.map((p) => p.name) ?? [],
          writable: head.writable,
          bindings: head.bindings,
        })
      if (name === 'ps_preview') {
        const b = a.box
        demand(
          boxOK(b, book.meta) &&
            width(b) <= 256 &&
            height(b) <= 256 &&
            !!a.planId === (a.plane !== undefined),
          'INVALID_REGION'
        )
        const op = a.planId ? queued.plan.ops.filter((o) => o.rgba || o.gray)[a.plane] : null
        demand(a.planId ? op : doc, 'NO_SOURCE')
        const source = op?.rgba ?? doc.imageData.data,
          box = op?.box ?? { left: 0, top: 0, right: doc.size.width, bottom: doc.size.height }
        const data = Buffer.alloc(area(b) * 4)
        for (let y = b.top; y < b.bottom; y++)
          for (let x = b.left; x < b.right; x++) {
            if (x < box.left || y < box.top || x >= box.right || y >= box.bottom) continue
            if (op && !op.rgba) {
              const v = op.gray[y * book.meta.width + x]
              data.set([v, v, v, 255], offset(b, x, y))
              continue
            }
            const k = offset(box, x, y)
            data.set(source.subarray(k, k + 4), offset(b, x, y))
          }
        return ok(
          {
            box: b,
            sha256: sha(data),
            source: op ? (op.rgba ? 'proposed-layer' : 'proposed-mask') : 'saved',
          },
          PNG.sync.write({ data, width: width(b), height: height(b) })
        )
      }
      demand(name === 'ps_export' && bytes && !head.frozen, 'NO_SOURCE')
      const png = colorPNG(doc.imageData, doc.profile)
      const output = join(book.base, 'export-' + a.exportId)
      await mkdir(output)
      await put(join(output, 'master.psd'), bytes)
      await put(join(output, 'print.png'), png)
      demand(sha(await readSmall(join(output, 'master.psd'), maxBytes)) === head.source)
      verifyPNG(await readSmall(join(output, 'print.png'), maxBytes), doc.imageData, doc.profile)
      const info = { revision: head.revision, psd: head.source, png: sha(png), exportId: a.exportId }
      await book.save(output, 'export', info)
      return ok({ ...info, verified: true })
    } catch (e) {
      const reason =
        e instanceof z.ZodError
          ? 'INVALID_ARGUMENT'
          : e.code === 'EEXIST'
            ? 'CONFLICT'
            : /^[A-Z_]{2,45}$/.test(e.message)
              ? e.message
              : 'UNVERIFIED'
      return {
        data: {
          status: 'error',
          code: started ? 'UNKNOWN' : reason,
          ...(started ? { outcome: 'unknown', requestId: input.requestId } : {}),
        },
      }
    } finally {
      if (owned) busy = false
    }
  }
  return { tools, call }
}
