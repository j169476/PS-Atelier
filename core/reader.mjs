import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  toolsFor,
  ensure,
  limits,
  operationVersion,
  parse,
  ReadError,
  schemaVersion,
  workKey,
} from './contracts.mjs'
import { render, requestBounds } from './pixels.mjs'
import { compareFrames } from './verify.mjs'
import { layout } from './batch.mjs'
import { pathGeometry } from './drawing/path.mjs'
import { strokeGeometry, validTrial } from './drawing/stroke.mjs'
const { compile: compileFill } = pathGeometry()
const compileStroke = strokeGeometry(pathGeometry())
const brushAssets = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{128}$/),
  counts: z.array(z.int().min(0)).length(2),
  canRestore: z.boolean(),
  trial: z.array(z.int().min(0).max(3)).length(2),
})
const widths = z.array(z.number().positive().max(128)).length(19)
async function inventory(host, sessionId, signal) {
  const { revision, counts, canRestore, trial } = brushAssets.parse(await host.assets(sessionId, signal))
  return {
    assetRevision: revision,
    profile: 'A0-1',
    diameter: 32,
    spacing: 25,
    hardness: 100,
    rgb: [40, 40, 40],
    canRestore,
    presets: ['hard-round', 'pressure-round'].map((preset, i) => ({
      preset,
      pressureSensitive: i === 1,
      matches: counts[i],
      status: !counts[i]
        ? 'BRUSH_MISSING'
        : counts[i] > 1
          ? 'BRUSH_AMBIGUOUS'
          : !canRestore
            ? 'BRUSH_STATE'
            : 'ready',
      trials: { off: !!(trial[i] & 1), on: !!(trial[i] & 2) },
    })),
  }
}
async function requireBrush(op, host, sessionId, signal) {
  if (op?.op !== 'brush.stroke') return
  const info = await inventory(host, sessionId, signal)
  const preset = info.presets.find((p) => p.preset === op.preset)
  ensure(preset.status === 'ready', preset.status)
  ensure(info.assetRevision === op.assetRevision, 'STALE_ASSET')
}

const key = z.string().min(1).max(256)
const label = z.string().max(512)
const box = z.strictObject({ left: z.int(), top: z.int(), right: z.int(), bottom: z.int() })
const layerSchema = z.strictObject({
  key,
  parent: key.nullable(),
  name: label,
  kind: z.enum(['pixel', 'text', 'group', 'other']),
  visible: z.boolean(),
  selected: z.boolean(),
  bounds: box.nullable(),
  opacity: z.number().min(0).max(100),
  locks: z.strictObject({ all: z.boolean(), pixels: z.boolean(), position: z.boolean(), alpha: z.boolean() }),
})
const snapshots = z
  .array(
    z.strictObject({
      key,
      version: key,
      name: label,
      width: z.int().positive(),
      height: z.int().positive(),
      mode: z.literal('RGB'),
      depth: z.literal(8),
      profile: z.literal('sRGB IEC61966-2.1'),
      channels: z.array(label).max(64),
      activeChannels: z.array(label).max(64),
      selection: box.nullable(),
      layers: z.array(layerSchema).max(500),
      work: z
        .strictObject({
          key: workKey,
          origin: z.enum(['new', 'copy']),
          paths: z.int().min(0).max(12),
          active: z.boolean().optional(),
          batches: z.int().min(0).max(8).optional(),
          restoredLayers: z.int().min(0).max(8).optional(),
        })
        .optional(),
    })
  )
  .max(20)
const hash = (...items) => createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 32)
function bind(sessionId, doc) {
  const documentRef = hash(sessionId, 'document', doc.key)
  const observedRevision = hash(documentRef, doc)
  const refs = new Map(doc.layers.map((l) => [l.key, hash(documentRef, 'layer', l.key)]))
  ensure(refs.size === doc.layers.length)
  const layers = doc.layers.map(({ key, parent, ...l }) => {
    ensure(!parent || doc.layers.some((g) => g.key === parent && g.kind === 'group' && g.key !== key))
    return { ...l, layerRef: refs.get(key), parentRef: refs.get(parent) ?? null, protected: true }
  })
  return {
    doc,
    layers,
    summary: {
      name: doc.name,
      documentRef,
      observedRevision,
      width: doc.width,
      height: doc.height,
      ...(doc.work ? { work: doc.work } : {}),
    },
  }
}
function inspect({ doc, layers, summary }, { groupRef = null, limit = limits.pageSize, offset = 0 }) {
  if (groupRef)
    ensure(
      layers.some((l) => l.layerRef === groupRef && l.kind === 'group'),
      'INVALID_LAYER'
    )
  const children = layers.filter((l) => l.parentRef === groupRef)
  ensure(offset <= children.length, 'INVALID_ARGUMENT')
  const { mode, depth, profile, channels, activeChannels, selection } = doc
  return {
    ...summary,
    mode,
    depth,
    profile,
    channels,
    activeChannels,
    selection,
    unit: 'px',
    order: 'top-first',
    layerCount: layers.length,
    groupRef,
    total: children.length,
    nextOffset: offset + limit < children.length ? offset + limit : null,
    layers: children.slice(offset, offset + limit),
  }
}

// Compare host identities across sessions without retaining old public bindings.
// A commit may change only the work history, its selection and a new top layer.
function checkpoint(docs, sessionId, committed = false, retained = 0) {
  return hash(
    docs.map(({ doc }) => {
      const key = doc.key.startsWith(sessionId + ':') ? doc.key.slice(sessionId.length + 1) : doc.key
      if (!doc.work) return { ...doc, key }
      const { version, layers, work, ...rest } = doc
      return {
        ...rest,
        key,
        work: { ...work, paths: work.paths - retained, batches: 0 },
        layers: layers.slice(committed ? 1 : 0).map(({ selected, ...l }) => l),
      }
    })
  )
}
function verifyPaint(proof, guard, sessionId) {
  const docs = snapshots.parse(proof.docs).map((d) => bind(sessionId, d))
  const works = docs.filter((d) => d.doc.work)
  const after = works[0]
  ensure(
    works.length === 1 &&
      after.doc.work.active &&
      after.doc.work.key === guard.workKey &&
      proof.compositeVerified === true &&
      proof.structureVerified === true
  )
  const rollback = proof.outcome === 'rolledBack'
  ensure(checkpoint(docs, sessionId, !rollback, rollback ? 0 : (guard.retainedPaths ?? 0)) === guard.state)
  if (rollback) {
    ensure(
      after.doc.version === guard.version &&
        after.doc.work.batches === guard.batches &&
        hash(after.doc.layers.map((l) => l.selected)) === guard.selected
    )
    return {
      rollback: true,
      code: proof.cancelled ? 'CANCELLED' : guard.stroke && proof.trialFailed ? 'BRUSH_TRIAL' : 'ROLLED_BACK',
    }
  }
  if (guard.retainedPaths !== undefined)
    ensure(
      proof.pathsVerified === true &&
        Number.isInteger(proof.paintedPixels) &&
        proof.paintedPixels > 0 &&
        proof.paintedPixels <= guard.maxPixels
    )
  if (guard.outline) ensure(hash(proof.outline ?? null) === hash(guard.outline))
  if (guard.stroke) {
    ensure(
      proof.toolRestored === true &&
        widths.safeParse(proof.trialWidths).success &&
        widths.safeParse(proof.strokeWidths).success
    )
    ensure(validTrial(guard.stroke, proof.trialWidths))
  }
  const top = after.layers[0]
  ensure(
    proof.outcome === 'committed' &&
      after.doc.work.batches === guard.batches + 1 &&
      after.doc.version !== guard.version &&
      after.doc.layers[0].key === proof.layerKey &&
      hash(top.name) === guard.name &&
      top.kind === 'pixel' &&
      top.selected &&
      after.layers.slice(1).every((l) => !l.selected) &&
      proof.layerVerified === true
  )
  return {
    ...after.summary,
    rollback: false,
    changedLayerRefs: [top.layerRef],
    checks: [
      'structure',
      'new-layer-pixels',
      'full-composite',
      'history',
      ...(guard.stroke
        ? ['paths', 'stroke-envelope', 'trial-rollback', 'tool-restored']
        : guard.retainedPaths !== undefined
          ? ['paths', 'fill-mask']
          : []),
    ],
    ...(guard.retainedPaths !== undefined ? { paintedPixels: proof.paintedPixels } : {}),
    ...(guard.outline ? { outline: guard.outline } : {}),
    ...(guard.stroke
      ? {
          stroke: {
            ...guard.stroke,
            toolRestored: true,
            trialWidths: proof.trialWidths,
            widths: proof.strokeWidths,
          },
        }
      : {}),
    saved: false,
  }
}

// HostReader.list() returns ordered, validated snapshots. read() must bind its read to
// the exact snapshot and return the state observed during the same operation.
// The PNG encoder is injected so transport, Photoshop and file APIs stay outside core.
export function createReader({ host, encode, pixels = 'none', now = Date.now }) {
  ensure(['none', 'region', 'full'].includes(pixels), 'INVALID_ARGUMENT')
  const localSession = randomUUID()
  const catalog = toolsFor(host)
  const plans = new Map(),
    receipts = new Map()
  const common = {
    schemaVersion,
    operationVersion,
    projectId: host.projectId,
    backend: host.backend,
    appliedOps: [],
    changedLayerRefs: [],
    artifactRefs: [],
    warnings: [],
  }
  let busy = false,
    activeJob
  return async function call(name, input, signal) {
    const sessionId = host.sessionId ?? localSession
    let ownJob
    let acquired = false
    let dispatched = false
    const check = () => ensure(!signal?.aborted, 'CANCELLED')
    const success = (fields, image) => {
      ensure((host.sessionId ?? localSession) === sessionId, 'STALE_BINDING')
      return { data: { ...common, sessionId, status: 'ok', ...fields }, image }
    }
    try {
      ensure(
        catalog.some((t) => t.name === name),
        'UNSUPPORTED_TOOL'
      )
      const args = parse(name, input, host.pathFill, !!host.assets, host.compileOutline)
      check()
      if (args.projectId) ensure(args.projectId === host.projectId, 'STALE_BINDING')
      if (args.sessionId && name !== 'ps_apply') ensure(args.sessionId === sessionId, 'STALE_BINDING')
      if (name === 'ps_job' && args.action !== 'reconcile') {
        if (activeJob?.id === args.requestId) {
          if (args.action === 'cancel') activeJob.controller.abort()
          return success({
            requestId: args.requestId,
            outcome: activeJob.signal.aborted ? 'cancelling' : 'running',
            verified: false,
            appliedOps: null,
          })
        }
        const report = await host.job(args, signal)
        return success({
          ...report,
          ...(args.action === 'cancel' ? { cancelRequested: false } : {}),
          ...(report.outcome === 'unknown' ? { recovery: new ReadError('UNKNOWN').message } : {}),
        })
      }
      if (name === 'ps_apply' && activeJob?.id === args.requestId) {
        ensure(activeJob.digest === hash(args), 'REQUEST_CONFLICT')
        throw new ReadError('BUSY')
      }
      if (name === 'ps_apply' && receipts.has(args.requestId)) {
        const previous = receipts.get(args.requestId)
        ensure(previous.digest === hash(args), 'REQUEST_CONFLICT')
        if (previous.data.sessionId === sessionId)
          return { data: { ...structuredClone(previous.data), replayed: true } }
      }
      if (name === 'ps_preview') ensure(pixels !== 'none', 'PIXELS_DISABLED')
      ensure(!busy, 'BUSY')
      busy = acquired = true
      if (name === 'ps_job') {
        const report = await host.job(args, signal, (proof, guard) => {
          ensure(proof.docs.every((d) => d.key.startsWith(sessionId + ':')))
          return verifyPaint(proof, guard, sessionId)
        })
        return success(report)
      }
      if (name === 'ps_apply') {
        const controller = new AbortController()
        signal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
        ownJob = activeJob = { id: args.requestId, digest: hash(args), controller, signal }
        if (host.job) {
          const report = await host.job({ requestId: args.requestId, digest: activeJob.digest }, signal)
          if (report) {
            ensure(report.outcome !== 'unknown', 'UNKNOWN')
            return success({
              ...report,
              replayed: true,
              historical: true,
              ...(report.outcome === 'committed'
                ? {}
                : { status: 'error', recovery: new ReadError(report.code).message }),
            })
          }
        }
        ensure(args.sessionId === sessionId, 'STALE_BINDING')
        check()
      }
      if (name === 'ps_capabilities') {
        if (args.help)
          ensure(
            catalog.some((t) => t.name === args.help),
            'UNSUPPORTED_TOOL'
          )
        const { available, version, reason, transport } = await host.status(signal)
        check()
        const tools = catalog.map(({ name }) => ({
          name,
          enabled:
            name === 'ps_capabilities' ||
            ['ps_job', 'ps_checkpoint', 'ps_verify'].includes(name) ||
            (available &&
              (name !== 'ps_preview' || pixels !== 'none') &&
              (!['ps_document', 'ps_plan', 'ps_apply'].includes(name) || !transport?.frozen)),
          ...(!available && !['ps_capabilities', 'ps_job', 'ps_checkpoint', 'ps_verify'].includes(name)
            ? { reason: reason ?? 'UNAVAILABLE' }
            : ['ps_document', 'ps_plan', 'ps_apply'].includes(name) && transport?.frozen
              ? { reason: 'UNKNOWN' }
              : name === 'ps_preview' && pixels === 'none'
                ? { reason: 'PIXELS_DISABLED' }
                : {}),
        }))
        return success({
          available,
          photoshopConnected: available && ['photoshop', 'panel'].includes(host.backend),
          ...(transport ? { transport } : {}),
          hostVersion: version,
          evidence: host.evidence,
          pixels,
          limits,
          tools,
          writeEnabled: available && Boolean(host.document) && !transport?.frozen,
          ...(host.document
            ? {
                documents: {
                  actions: ['new', 'copy', 'open', 'close'],
                  size: [1024, 1024],
                  maxOpenWork: 1,
                  originalsProtected: true,
                },
              }
            : {}),
          ...(host.comparison
            ? {
                verification: {
                  source: host.study ? 'study' : 'checkpoints',
                  ...(host.study ? { pair: host.study } : {}),
                  version: 1,
                  regions: 8,
                  cropPixels: pixels === 'none' ? 0 : limits.regionPixels,
                  existingLayers: 'protected',
                  verdicts: ['PASS', 'FAIL', 'INCONCLUSIVE'],
                },
              }
            : {}),
          ...(host.checkpoint
            ? {
                checkpoints: {
                  actions: [
                    'list',
                    'verify',
                    ...(!transport?.frozen ? ['restore'] : []),
                    ...(available && !transport?.frozen ? ['create'] : []),
                  ],
                  restoreOpensDocument: false,
                  format: 'PSD',
                },
              }
            : {}),
          ...(host.paint
            ? {
                paint: {
                  operations: [
                    'layer.create',
                    'pixel.fillRect',
                    ...(host.pathFill ? ['path.fill'] : []),
                    ...(host.assets ? ['brush.stroke'] : []),
                    ...(host.compileOutline ? ['path.stroke'] : []),
                  ],
                  ...(host.pathFill
                    ? { path: { rule: 'evenOdd', maxPoints: 48, maxSubpaths: 8, keep: true } }
                    : {}),
                  ...(host.assets
                    ? { stroke: { diameter: 32, maxBoxPixels: 131072, trial: 'rollback' } }
                    : {}),
                  ...(host.compileOutline
                    ? {
                        outline: {
                          version: 1,
                          maxBoxPixels: 131072,
                          maxAnchors: 16,
                          maxWidth: 64,
                          maxStops: 16,
                          source: 'ps_job',
                        },
                      }
                    : {}),
                  position: 'top',
                  onlyNewLayer: true,
                  maxBatches: 8,
                  maxRects: 8,
                  maxBoxPixels: 65536,
                  planSeconds: 90,
                  autosave: false,
                },
              }
            : {}),
          disabled: {
            ...(!host.paint
              ? { write: host.document ? 'NO_CANVAS_EDITS' : 'READ_ONLY' }
              : { existingLayers: 'PROTECTED' }),
            mask: 'UNSUPPORTED',
            nativeDownsample: 'UNVERIFIED',
          },
          ...(args.help ? { help: catalog.find((t) => t.name === args.help) } : {}),
        })
      }
      if (name === 'ps_verify') {
        const { before, after, workKey, evidence } = args
        const scope = { source: host.study ? 'study' : 'checkpoints', workKey, before, after }
        ensure(host.study || args.maskIndex === undefined, 'INVALID_ARGUMENT')
        if (evidence) {
          ensure(pixels !== 'none', 'PIXELS_DISABLED')
          requestBounds(host.study ?? { width: 1024, height: 1024 }, evidence, 'region')
        }
        ensure(
          args.regions.every(
            (r) => r.right <= (host.study?.width ?? 1024) && r.bottom <= (host.study?.height ?? 1024)
          ),
          'INVALID_ARGUMENT'
        )
        let pair
        try {
          pair = await host.comparison(args, signal)
        } catch (e) {
          if (e instanceof ReadError && e.code === 'CHECKPOINT_INVALID') {
            check()
            return success({ ...scope, verdict: 'INCONCLUSIVE', reasons: ['CHECKPOINT_INVALID'] })
          }
          throw e
        }
        check()
        let result
        try {
          result = compareFrames(pair.before, pair.after, args)
        } catch (e) {
          if (e instanceof ReadError && e.code === 'UNVERIFIED')
            return success({ ...scope, verdict: 'INCONCLUSIVE', reasons: ['UNVERIFIED'] })
          throw e
        }
        const data = { ...scope, versions: pair.versions, ...result.report }
        if (!result.image) return success(data)
        const { bytes, ...info } = result.image
        const png = await encode(bytes, info.width, info.height)
        check()
        ensure(png?.length > 0 && png.length <= limits.pngBytes, 'LIMIT_EXCEEDED')
        return success({ ...data, evidence: info }, png)
      }
      if (name === 'ps_assets') return success(await inventory(host, sessionId, signal))
      if (name === 'ps_checkpoint' && args.action !== 'create') {
        const result = await host.checkpoint(args, signal)
        return success({ action: args.action, ...result })
      }
      if (['ps_document', 'ps_plan', 'ps_apply', 'ps_checkpoint'].includes(name)) {
        const status = await host.status(signal)
        ensure(!status.transport?.frozen, 'UNKNOWN')
        ensure(status.available, status.reason ?? 'UNAVAILABLE')
        check()
      }
      let plan
      if (name === 'ps_apply') {
        plan = plans.get(args.planId)
        ensure(plan && plan.expiresAt > now(), 'PLAN_EXPIRED')
        ensure(
          ['projectId', 'sessionId', 'documentRef', 'workKey', 'expectedRevision'].every(
            (k) => args[k] === plan.input[k]
          ),
          'STALE_BINDING'
        )
        plans.delete(args.planId)
      }
      const docs = snapshots.parse(await host.list(signal)).map((d) => bind(sessionId, d))
      check()
      ensure((host.sessionId ?? localSession) === sessionId, 'STALE_BINDING')
      ensure(new Set(docs.map((d) => d.summary.documentRef)).size === docs.length)
      if (name === 'ps_document') {
        const { action, workKey } = args
        const selected = docs.find((d) => d.summary.documentRef === args.documentRef)
        if (args.documentRef) {
          ensure(selected, 'STALE_BINDING')
          ensure(selected.summary.observedRevision === args.expectedRevision, 'STALE_REVISION')
        }
        if (action === 'close')
          ensure(selected.doc.work?.key === workKey && !selected.doc.work.batches, 'PROTECTED')
        else {
          if (action === 'copy') ensure(!selected.doc.work, 'PROTECTED')
          ensure(!docs.some((d) => d.doc.work), 'BUSY')
        }
        const operation = {
          action,
          workKey,
          sessionId,
          ...(selected ? { key: selected.doc.key, version: selected.doc.version } : {}),
        }
        dispatched = true
        const result = await host.document(operation, signal)
        ensure((host.sessionId ?? localSession) === sessionId, 'UNKNOWN')
        const updated = snapshots.parse(result).map((d) => bind(sessionId, d))
        const work = updated.filter((d) => d.doc.work)
        ensure(action === 'close' ? !work.length : work.length === 1 && work[0].doc.work.key === workKey)
        return success({
          action,
          workKey,
          appliedOps: ['document.' + action],
          ...(work.length ? work[0].summary : { closed: true }),
        })
      }
      if (!args.documentRef) return success({ documents: docs.map((d) => d.summary) })
      const target = docs.find((d) => d.summary.documentRef === args.documentRef)
      ensure(target, 'STALE_BINDING')
      const { doc, summary, layers } = target
      if (args.expectedRevision) ensure(summary.observedRevision === args.expectedRevision, 'STALE_REVISION')
      if (name === 'ps_inspect') return success(inspect(target, args))
      if (name === 'ps_checkpoint') {
        ensure(doc.work?.key === args.workKey && !doc.selection, 'PROTECTED')
        ensure(doc.work.active, 'INACTIVE')
        const result = await host.checkpoint(
          {
            ...args,
            key: doc.key,
            version: doc.version,
            layers: doc.layers.length,
            origin: doc.work.origin,
            paths: doc.work.paths,
          },
          signal
        )
        return success({ action: 'create', ...summary, ...result })
      }
      if (name === 'ps_plan' || name === 'ps_apply') {
        ensure(doc.work?.key === args.workKey, 'PROTECTED')
        ensure(doc.work.active, 'INACTIVE')
        ensure(
          doc.work.batches + (doc.work.restoredLayers ?? 0) < 8 &&
            !doc.selection &&
            doc.width === 1024 &&
            doc.height === 1024 &&
            doc.channels.length === 3 &&
            JSON.stringify(doc.channels) === JSON.stringify(doc.activeChannels) &&
            doc.layers.filter((l) => l.selected).length === 1,
          'PROTECTED'
        )
        if (name === 'ps_plan') {
          const area = layout(
            args.operations,
            host.pathFill ? compileFill : null,
            host.assets ? compileStroke : null,
            host.compileOutline
          )
          if (area) await requireBrush(args.operations[1], host, sessionId, signal)
          ensure(area, 'INVALID_ARGUMENT')
          ensure(!doc.layers.some((l) => l.name === args.operations[0].name), 'PROTECTED')
          for (const [id, p] of plans)
            if (p.expiresAt <= now() || p.input.sessionId !== sessionId) plans.delete(id)
          ensure(plans.size < 32, 'LIMIT_EXCEEDED')
          const planId = randomUUID(),
            expiresAt = now() + 90000
          plans.set(planId, { input: args, expiresAt })
          return success({
            ...summary,
            planId,
            expiresAt,
            operationDigest: hash(args),
            operations: structuredClone(args.operations),
            ...area,
            existingLayersProtected: true,
            undoSteps: 1,
            autosave: false,
          })
        }
        const { operations } = plan.input
        const area = layout(
          operations,
          host.pathFill ? compileFill : null,
          host.assets ? compileStroke : null,
          host.compileOutline
        )
        await requireBrush(operations[1], host, sessionId, signal)
        ensure(plan.expiresAt > now(), 'PLAN_EXPIRED')
        const guard = {
          workKey: args.workKey,
          version: doc.version,
          batches: doc.work.batches,
          name: hash(operations[0].name),
          ...(area.outline ? { outline: area.outline } : {}),
          ...(area.brush
            ? { stroke: { preset: operations[1].preset, pressure: operations[1].pressure } }
            : {}),
          ...(area.retainedPaths !== undefined
            ? { retainedPaths: area.retainedPaths, maxPixels: area.pixels }
            : {}),
          selected: hash(doc.layers.map((l) => l.selected)),
          state: checkpoint(docs, sessionId),
        }
        const validate = (proof) => {
          ensure(proof.docs.some((d) => d.work && d.key === doc.key))
          const result = verifyPaint(proof, guard, sessionId)
          return result.rollback ? result : { ...result, appliedOps: operations.map((o) => o.op), ...area }
        }
        check()
        dispatched = true
        const verified = await host.paint(
          {
            sessionId,
            requestId: args.requestId,
            guard,
            digest: hash(args),
            pixels: area.pixels,
            workKey: args.workKey,
            key: doc.key,
            version: doc.version,
            expiresAt: plan.expiresAt,
            operations,
          },
          signal,
          validate
        )
        ensure((host.sessionId ?? localSession) === sessionId, 'UNKNOWN')
        const r = success({
          requestId: args.requestId,
          planId: args.planId,
          ...verified,
          ...(verified.rollback
            ? {
                status: 'error',
                outcome: 'rolledBack',
                recovery: 'The previous state was verified. Inspect before planning again.',
              }
            : { outcome: 'committed' }),
        })
        receipts.set(args.requestId, { digest: hash(args), data: structuredClone(r.data) })
        return r
      }
      const bounds = requestBounds(doc, args, pixels)
      const index = layers.findIndex((l) => l.layerRef === args.layerRef)
      if (args.layerRef) ensure(layers[index]?.kind === 'pixel', 'INVALID_LAYER')
      const layer = doc.layers[index]
      const frame = await host.read(doc, layer, bounds, signal)
      check()
      ensure(frame.documentKey === doc.key && frame.layerKey === (layer?.key ?? null), 'STALE_BINDING')
      ensure(frame.version === doc.version, 'STALE_REVISION')
      const { bytes, ...geometry } = render(frame, bounds, args.scale)
      const image = await encode(bytes, geometry.width, geometry.height)
      check()
      ensure(image?.length > 0 && image.length <= limits.pngBytes, 'LIMIT_EXCEEDED')
      return success(
        {
          documentRef: summary.documentRef,
          observedRevision: summary.observedRevision,
          layerRef: args.layerRef ?? null,
          source: layer ? 'raw-layer' : 'composite',
          actualBounds: bounds,
          profile: doc.profile,
          ...geometry,
          checks: ['target', 'revision', 'geometry', 'byte-count'],
        },
        image
      )
    } catch (error) {
      const e =
        (error instanceof ReadError && error.code === 'UNKNOWN') ||
        (dispatched && (!(error instanceof ReadError) || error.code === 'UNVERIFIED'))
          ? new ReadError('UNKNOWN')
          : signal?.aborted
            ? new ReadError('CANCELLED')
            : error instanceof ReadError
              ? error
              : new ReadError('UNVERIFIED')
      return {
        data: {
          ...common,
          sessionId,
          status: 'error',
          code: e.code,
          recovery: e.message,
          ...(workKey.safeParse(input?.requestId).success && ['ps_job', 'ps_apply'].includes(name)
            ? { requestId: input.requestId }
            : {}),
          ...(e.code === 'UNKNOWN' ? { outcome: 'unknown', appliedOps: null } : {}),
        },
      }
    } finally {
      if (ownJob) activeJob = undefined
      if (acquired) busy = false
    }
  }
}
