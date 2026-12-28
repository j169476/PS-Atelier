import { randomUUID } from 'node:crypto'
import { writeFile, readFile, mkdir, rename, copyFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { demand } from '../core/studio.mjs'
import { sample, view, selectionSchema, warpSchema, repairSchema } from '../core/region.mjs'
import { loadSet } from './brush-library.mjs'
import { brushProtocol } from './brushes.mjs'
import { nativeEdit, nativeOps } from './native-edit.mjs'
import { runNative } from './native-brushes.mjs'
import { qaBundle } from '../scripts/resume-probe.mjs'
import { exchange } from './folio-files.mjs'
import { editRaster, implementsEdit, target } from './folio-edit.mjs'
import { full, bounds, composite, diff, png, deliver } from './folio-psd.mjs'
import { local, readSmall } from './store.mjs'
import {
  baseFor,
  head,
  materialize,
  persist,
  publish,
  readStep,
  stamp,
  uid,
  hash,
  sourceFile,
  scanPSD,
  digestFile,
  takeHand,
  pngImage,
} from './folio-store.mjs'

const step = z.int().min(0).max(99999),
  point = z.tuple([z.int().min(0), z.int().min(0)])
const binding = { projectId: uid, sessionId: uid, revision: stamp }
const filename = z.string().min(1).max(512)
const viewport = { ...binding, planId: uid.optional(), layer: z.int().positive().optional() }
const box = z.strictObject({ left: z.int(), top: z.int(), right: z.int(), bottom: z.int() })
const tools = {
  ps_capabilities: [
    'Check isolated folio identity, desktop read availability, workspace and operations. No Photoshop document is a write target.',
    {},
  ],
  ps_document: [
    'Use current binding. status lists session copies. desktop explicitly reads active Photoshop metadata. open copies a workspace PNG/PSD by relative file. select switches to a known copy by targetId. Refresh binding after switching.',
    {
      ...binding,
      action: z.enum(['status', 'desktop', 'open', 'select']),
      file: filename.optional(),
      sha: stamp.optional(),
      targetId: uid.optional(),
    },
  ],
  ps_help: [
    'Get a single operation schema. No arguments shows available topic names.',
    { topic: z.string().max(64).optional() },
  ],
  ps_inspect: [
    'Inspect paged layers bottom to top. Native rows have a separate psId.',
    {
      ...binding,
      offset: step.default(0),
      limit: z.int().min(1).max(48).default(16),
      query: z.string().max(72).optional(),
    },
  ],
  ps_view: [
    'See the composite or one layer, optionally a proposed composite or pixel differences. Box is half-open in document pixels.',
    {
      ...viewport,
      box: box.optional(),
      edge: z.int().min(1).max(2048).default(768),
      difference: z.boolean().default(false),
    },
  ],
  ps_measure: [
    'Sample straight RGBA and measure successive document-pixel points.',
    { ...viewport, points: z.array(point).min(1).max(64), radius: z.int().min(0).max(64).default(0) },
  ],
  ps_plan: [
    'Plan with a fresh UUID requestId. See ps_help. Use one of edits, native, restore or hand. Native edits switch to the preserved PSD mode on apply.',
    {
      ...binding,
      requestId: uid,
      edits: z
        .array(z.looseObject({ type: z.string() }))
        .min(1)
        .max(64)
        .optional(),
      native: z
        .array(z.looseObject({ type: z.string() }))
        .min(1)
        .max(16)
        .optional(),
      restore: z.strictObject({ step, revision: stamp }).optional(),
      hand: uid.optional(),
    },
  ],
  ps_apply: [
    'Commit a matching unexpired plan once. Check ps_job on interruption.',
    { ...binding, planId: uid, requestId: uid },
  ],
  ps_job: ['Resolve an interrupted request. Never replay an unknown operation.', { requestId: uid }],
  ps_checkpoint: ['Read revision and proof at a recorded step.', { ...binding, step }],
  ps_export: [
    'Write a fresh export directory using a UUID exportId. Optional file publishes a new relative workspace PSD with decoded verification. Never overwrites.',
    { ...binding, exportId: uid, file: filename.optional() },
  ],
}
const schemas = Object.fromEntries(Object.entries(tools).map(([k, [, shape]]) => [k, z.strictObject(shape)]))
const json = (t) => z.toJSONSchema(t, { target: 'draft-7', reused: 'ref' })
const summary = ({ step, revision, requestId, parent, proof }) => ({
  step,
  revision,
  requestId,
  parent,
  proof,
})
async function request(dir, requestId, n) {
  for (let i = n; i >= 0; i--) {
    const r = await readStep(dir, i)
    if (r.requestId === requestId) return { outcome: 'committed', ...summary(r) }
  }
  const busy = await pending(dir)
  return { outcome: busy?.requestId === requestId ? 'unknown' : 'missing' }
}
async function pending(dir) {
  try {
    return JSON.parse(await readSmall(join(dir, 'pending'), 1024))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
async function pixels(dir, doc, layer) {
  if (doc.kind === 'native') {
    demand(!layer, 'NATIVE_COMPOSITE_ONLY')
    const im = (await scanPSD(await sourceFile(dir, doc), true)).imageData
    demand(im, 'MISSING_PREVIEW')
    return im
  }
  return target(await materialize(dir, doc), layer || 'composite')
}
const operationExamples = {
  strokes: {
    type: 'strokes',
    id: 2,
    steps: [
      {
        type: 'ink',
        knots: [
          [
            [2, 4],
            [2, 4],
            [3, 4],
          ],
          [
            [6, 6],
            [8, 6],
            [8, 6],
          ],
        ],
        widths: [
          [0, 1],
          [1, 2],
        ],
        ink: {
          id: 'line-1',
          seed: 1,
          renderer: 'ink-v1',
          hardness: 1,
          aspect: 1,
          spacing: 0.75,
          opacity: 1,
          flow: [
            [0, 1],
            [1, 1],
          ],
          grain: 0,
          colors: [
            [0, 12, 14, 17],
            [1, 30, 33, 44],
          ],
        },
      },
    ],
  },
  partition: { type: 'partition' },
  empty: { type: 'empty', name: 'Highlights' },
  extract: {
    type: 'extract',
    source: 1,
    name: 'Pin',
    selection: { kind: 'ellipse', box: { left: 5, top: 5, right: 25, bottom: 30 } },
  },
  warp: { type: 'warp', ids: [2], warp: { kind: 'affine', shift: [12, 0] } },
  patch: {
    type: 'patch',
    source: 'composite',
    name: 'Fix',
    selection: { kind: 'rect', box: { left: 22, top: 10, right: 26, bottom: 20 } },
    repair: { kind: 'clone', shift: [10, 0] },
  },
  mask: { type: 'mask', id: 2, selection: { kind: 'alpha', feather: 2 } },
  meta: { type: 'meta', id: 2, opacity: 65 },
  native: [{ type: 'brightness', name: 'Value', brightness: 10, contrast: 0 }],
}
export async function folioProtocol(projectId, { base, native = false, slot, workspace } = {}) {
  const files = workspace ? await exchange(workspace) : null
  const copies = new Map([[projectId, null]])
  let desktop = null
  let dir = baseFor(projectId, base),
    sessionId = randomUUID()
  await local(dir)
  demand((await head(dir)).projectId === projectId, 'WRONG_PROJECT')
  let plan,
    busy = false
  const catalog = {
    ...schemas,
    ...implementsEdit,
    selection: selectionSchema,
    warpOptions: warpSchema,
    repairOptions: repairSchema,
    ...(native ? { native: nativeOps } : {}),
  }
  async function call(name, raw, signal) {
    const fail = (code) => ({ data: { status: 'error', code } })
    if (busy) return fail('BUSY')
    busy = true
    let started = false
    try {
      demand(Object.hasOwn(schemas, name), 'UNSUPPORTED_TOOL')
      const a = schemas[name].parse(raw)
      const r = await head(dir),
        doc = r.doc
      const ok = (data, image) => ({
        data: { status: 'ok', backend: 'atelier', projectId, sessionId, revision: r.revision, ...data },
        ...(image ? { image } : {}),
      })
      const idle = async () => demand(!(await pending(dir)), 'PENDING_JOB')
      const check = () => demand(!signal?.aborted, 'CANCELLED')
      check()
      if (name === 'ps_capabilities') {
        const wait = await pending(dir)
        return ok({
          isolated: {
            projectId,
            file: copies.get(projectId),
            sourceName: r.sourceName ?? null,
            sourceSha256: r.source,
            target: 'folio-copy',
          },
          desktop: {
            writeTarget: false,
            enabled: native,
            hostDetected: false,
            lastRead: desktop,
            refresh: native ? 'ps_document desktop' : null,
          },
          documents: {
            actions: ['status', ...(native ? ['desktop'] : []), ...(files ? ['open', 'select'] : [])],
            workspace: files?.root ?? null,
            exportFile: !!files,
            overwrite: false,
            import: files
              ? 'ps_document open with a relative .png or .psd file and optional sha'
              : 'Operator: node scripts/folio.mjs enroll FILE then restart with --run PROJECT_ID, or configure --workspace DIR.',
          },
          idFormat: 'UUID for requestId and exportId',
          kind: doc.kind,
          width: doc.width,
          height: doc.height,
          layers: doc.layers.length,
          parts: doc.atlas?.rows.length,
          step: r.step,
          writeEnabled: !wait,
          pending: wait?.requestId,
          hostEnabled: native,
          operations:
            doc.kind === 'raster'
              ? Object.keys(implementsEdit).filter(
                  (x) =>
                    !(
                      (x === 'shelf' && !slot) ||
                      (x === 'partition' && (!doc.atlas || doc.layers.length !== 1))
                    )
                )
              : [],
          maxEdge: 2048,
          maxPreviewEdge: 2048,
          maxInputEdge: 8192,
        })
      }
      if (name === 'ps_help') {
        if (!a.topic)
          return ok({
            topics: Object.keys(catalog),
            workflow:
              'ps_capabilities, optional ps_document, inspect, plan, view raster candidate, apply once, query job, export',
            ids: 'Use fresh UUIDs for requestId and exportId. Reuse the plan requestId for apply and job.',
            limits: { edits: 64, strokes: 2048, preview: 2048, expiresSeconds: 300 },
          })
        demand(Object.hasOwn(catalog, a.topic), 'UNKNOWN_TOPIC')
        return ok({
          schema: json(catalog[a.topic]),
          example: operationExamples[a.topic],
          note: {
            ps_document:
              'Use projectId, sessionId and revision from ps_capabilities. open and select require --workspace. Only the isolated copy can be edited. desktop requires --native.',
            ps_plan: 'requestId must be a fresh UUID. Native plans preview scope only.',
            strokes: 'Each step needs its own ink.id within the batch.',
            mask: 'alpha follows the current masked silhouette. Use null to remove a mask.',
            ps_job: 'Pass only requestId, without the session binding.',
          }[a.topic],
        })
      }
      if (name === 'ps_job') return ok(await request(dir, a.requestId, r.step))
      demand(a.projectId === projectId && a.sessionId === sessionId, 'STALE_BINDING')
      demand(a.revision === r.revision, 'STALE_REVISION')
      if (name === 'ps_document') {
        demand(
          (a.action === 'open') === !!a.file &&
            (!a.sha || !!a.file) &&
            (a.action === 'select') === !!a.targetId,
          'INVALID_ARGUMENT'
        )
        if (a.action === 'status')
          return ok({ copies: [...copies].map(([id, file]) => ({ projectId: id, file })) })
        if (a.action === 'desktop') {
          demand(native, 'NATIVE_DISABLED')
          const log = await runNative(await qaBundle('desktop', {}), {}, 40)
          const d = log.document
          desktop = {
            checkedAt: new Date().toISOString(),
            hostVersion: log.host,
            active: d
              ? {
                  id: d.id,
                  name: d.name,
                  dirty: d.dirty,
                  width: d.width,
                  height: d.height,
                  file: files?.desktopFile(d.path) ?? null,
                }
              : null,
          }
          return ok({ desktop, writeTarget: 'folio-copy' })
        }
        demand(files, 'WORKSPACE_DISABLED')
        await idle()
        if (a.action === 'open') demand(copies.size < 128, 'SESSION_LIMIT')
        else demand(copies.has(a.targetId), 'UNKNOWN_COPY')
        const ready = async () => {
          await idle()
          demand((await head(dir)).revision === r.revision, 'STALE_REVISION')
          check()
        }
        const id = a.file ? (await files.open(a.file, a.sha, base, ready)).projectId : a.targetId
        const next = baseFor(id, base)
        await local(next)
        const rec = await head(next)
        demand(rec.projectId === id, 'WRONG_PROJECT')
        demand(!(await pending(next)), 'PENDING_JOB')
        await ready()
        if (a.file) copies.set(id, a.file)
        dir = next
        projectId = id
        sessionId = randomUUID()
        plan = null
        return ok({
          revision: rec.revision,
          file: copies.get(id),
          sourceSha256: rec.source,
          kind: rec.doc.kind,
          width: rec.doc.width,
          height: rec.doc.height,
          layers: rec.doc.layers.length,
          writeTarget: 'folio-copy',
        })
      }
      if (name === 'ps_checkpoint') {
        demand(a.step <= r.step, 'INVALID_STEP')
        return ok({ checkpoint: summary(await readStep(dir, a.step)) })
      }
      if (name === 'ps_inspect') {
        const all = doc.layers.filter((l) => !a.query || l.name.toLowerCase().includes(a.query.toLowerCase()))
        const rows = all
          .slice(a.offset, a.offset + a.limit)
          .map(({ image, mask, ...l }) => ({ ...l, mask: !!mask, ...(image ? { box: bounds(image) } : {}) }))
        return ok({
          source: r.source,
          total: all.length,
          rows,
          ...(a.offset + rows.length < all.length ? { next: a.offset + rows.length } : {}),
        })
      }
      if (a.planId) {
        demand(plan?.planId === a.planId && r.revision === plan.parent, 'STALE_PLAN')
        demand(Date.now() < plan.expires, 'PLAN_EXPIRED')
      }
      if (name === 'ps_view' || name === 'ps_measure') {
        demand(!a.planId || plan.doc, 'HOST_COMMIT_REQUIRED')
        let img = await pixels(dir, a.planId ? plan.doc : doc, a.layer)
        if (name === 'ps_measure') {
          const points = a.points.map(([x, y], i) => {
            const p = a.points[i - 1],
              dx = p ? x - p[0] : 0,
              dy = p ? y - p[1] : 0
            return {
              x,
              y,
              rgba: sample(img, [x, y], a.radius),
              distance: Math.hypot(dx, dy),
              angle: (Math.atan2(dy, dx) * 180) / Math.PI,
            }
          })
          return ok({ points })
        }
        if (a.difference) {
          demand(a.planId && !a.layer, 'DIFF_NEEDS_PLAN')
          img = diff(await pixels(dir, doc), img, true).image
        }
        const b = a.box || full(img),
          v = view(img, b, a.edge)
        return ok(
          {
            box: b,
            width: v.width,
            height: v.height,
            pixelToDocument: [
              (b.right - b.left) / v.width,
              0,
              0,
              (b.bottom - b.top) / v.height,
              b.left,
              b.top,
            ],
          },
          png(v)
        )
      }
      await idle()
      if (name === 'ps_plan') {
        demand([a.edits, a.native, a.hand, a.restore].filter(Boolean).length === 1, 'PICK_ONE')
        demand(Buffer.byteLength(JSON.stringify(a)) <= 6 * 1024 ** 2, 'PLAN_BUDGET')
        demand((await request(dir, a.requestId, r.step)).outcome === 'missing', 'REQUEST_REUSED')
        let proposed,
          details = {},
          ops,
          version
        if (a.edits) {
          demand(doc.kind === 'raster', 'NATIVE_ONLY')
          const before = await materialize(dir, doc)
          const result = await editRaster(dir, before, a.edits, slot)
          proposed = result.doc
          version = result.version
          details = {
            kind: 'raster',
            changed: result.changed,
            strokes: result.strokes,
            delta: diff(composite(before), composite(proposed)),
          }
        } else if (a.native) {
          demand(native, 'NATIVE_DISABLED')
          ops = nativeOps.parse(a.native)
          details = {
            kind: 'native',
            operations: ops.map((o) => ({ type: o.type, name: o.name })),
            preview: 'scope-only',
          }
        } else if (a.restore) {
          demand(a.restore.step <= r.step, 'INVALID_STEP')
          const prev = await readStep(dir, a.restore.step)
          demand(prev.revision === a.restore.revision, 'STALE_STEP')
          proposed = prev.doc
          details = { kind: 'restore', from: prev.step }
        } else {
          proposed = await takeHand(dir, a.hand, r.revision)
          details = { kind: 'hand', layers: proposed.layers.length, sha: proposed.file }
        }
        check()
        const info = {
          planId: randomUUID(),
          requestId: a.requestId,
          expires: Date.now() + 300000,
          details,
          recipe: hash(JSON.stringify(a)),
        }
        plan = { ...info, version, parent: r.revision, doc: proposed, ops, input: a }
        return ok(info)
      }
      if (name === 'ps_apply') {
        demand(plan.requestId === a.requestId, 'STALE_REQUEST')
        if (plan.version) demand((await loadSet(slot)).revision === plan.version, 'STALE_ASSET')
        check()
        const lock = join(dir, 'pending')
        await writeFile(lock, JSON.stringify({ requestId: a.requestId, revision: r.revision }), {
          flag: 'wx',
          flush: true,
        })
        const current = plan
        plan = null
        try {
          demand((await head(dir)).revision === r.revision, 'STALE_REVISION')
          demand(Date.now() < current.expires, 'PLAN_EXPIRED')
          const proof = { ...current.details, recipe: current.recipe }
          const journal = join(dir, current.recipe + '.plan')
          await writeFile(journal, JSON.stringify(current.input), { flag: 'wx', flush: true })
          let draft = current.doc
          if (current.ops) {
            const src =
              doc.kind === 'native' ? await sourceFile(dir, doc) : join(dir, a.requestId + '-input.psd')
            if (doc.kind !== 'native') await deliver(await materialize(dir, doc), src)
            const output = join(dir, a.requestId + '-result.psd')
            check()
            const report = await nativeEdit(src, output, current.ops, () => {
              check()
              started = true
            })
            const file = await digestFile(output)
            demand(report.reopened && report.originalsIntact && report.outputSha === file, 'HOST_UNVERIFIED')
            const dest = join(dir, file + '.psd')
            await rename(output, dest)
            draft = { kind: 'native', file, ...(await scanPSD(dest)) }
            proof.native = report
          }
          draft = await persist(dir, draft)
          if (draft.kind === 'native') await sourceFile(dir, draft)
          else await materialize(dir, draft)
          if (!current.ops) check()
          const rec = await publish(dir, r, {
            projectId,
            requestId: a.requestId,
            source: r.source,
            sourceName: r.sourceName,
            doc: draft,
            proof,
          })
          started = false
          return ok({ outcome: 'committed', ...summary(rec) })
        } finally {
          if (!started) await unlink(lock)
        }
      }
      demand(name === 'ps_export', 'UNSUPPORTED_TOOL')
      if (a.file) {
        demand(files, 'WORKSPACE_DISABLED')
        await files.preflight(a.file)
      }
      const dest = join(dir, 'export-' + a.exportId)
      await mkdir(dest)
      const file = join(dest, 'master.psd')
      let data, render
      if (doc.kind === 'native') {
        await copyFile(await sourceFile(dir, doc), file)
        demand((await digestFile(file)) === doc.file, 'EXPORT_STORAGE')
        data = { sha: doc.file, layers: doc.layers.length }
        render = await pixels(dir, doc)
      } else {
        const { render: img, ...result } = await deliver(await materialize(dir, doc), file)
        data = result
        render = img
      }
      const print = png(render)
      await writeFile(join(dest, 'print.png'), print, { flag: 'wx' })
      demand(hash(await readFile(join(dest, 'print.png'))) === hash(print), 'EXPORT_STORAGE')
      const info = {
        revision: r.revision,
        files: { psd: 'export-' + a.exportId + '/master.psd', png: 'export-' + a.exportId + '/print.png' },
        verification: doc.kind === 'native' ? 'preserved-file-hash' : 'decoded-psd',
        ...data,
        png: hash(print),
        exportId: a.exportId,
      }
      await writeFile(join(dest, 'verified.json'), JSON.stringify(info), { flag: 'wx', flush: true })
      check()
      if (a.file) info.published = await files.publish(file, a.file, info.sha, check)
      return ok({ verified: true, ...info })
    } catch (e) {
      if (started)
        return {
          data: {
            status: 'error',
            code: 'UNKNOWN',
            cause: /^[A-Z_]{2,48}$/.test(e.message) ? e.message : 'UNVERIFIED',
            outcome: 'unknown',
            requestId: raw.requestId,
          },
        }
      if (e instanceof z.ZodError)
        return {
          data: {
            status: 'error',
            code: 'INVALID_ARGUMENT',
            field: e.issues[0]?.path?.join('.').slice(0, 128),
            ...(e.issues[0]?.format === 'uuid' ? { expected: 'UUID' } : {}),
          },
        }
      return fail(
        e.code === 'EEXIST'
          ? 'CONFLICT'
          : e.code === 'ENOENT'
            ? 'FILE_NOT_FOUND'
            : /^[A-Z_]{2,48}$/.test(e.message)
              ? e.message
              : 'UNVERIFIED'
      )
    } finally {
      busy = false
    }
  }
  const project = {
    folio: true,
    tools: Object.entries(tools).map(([name, [description]]) => ({
      name,
      description,
      inputSchema: json(schemas[name]),
    })),
    call,
  }
  return native || slot ? brushProtocol({ native, slot, project }) : project
}
