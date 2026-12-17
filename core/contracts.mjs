import { z } from 'zod'

export const schemaVersion = 1
export const operationVersion = 1
export const limits = Object.freeze({
  pageSize: 50,
  regionPixels: 256 * 256,
  sourcePixels: 1024 * 1024,
  pngBytes: 1024 * 1024,
})
const ref = z.string().regex(/^[0-9a-f]{32}$/)
const integer = z.int().min(0).max(1000000)
export const rect = z.strictObject({ left: integer, top: integer, right: integer, bottom: integer })
const versions = {
  schemaVersion: z.literal(schemaVersion).optional(),
  operationVersion: z.literal(operationVersion).optional(),
}
const target = { projectId: z.string().min(1).max(64), sessionId: z.uuid(), documentRef: ref }
export const workKey = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
const definitions = {
  ps_capabilities: {
    description:
      'Report this reader’s backend, evidence, session, privacy limits and disabled operations. Request help for one tool.',
    input: z.strictObject({
      ...versions,
      help: z
        .enum([
          'ps_capabilities',
          'ps_inspect',
          'ps_preview',
          'ps_document',
          'ps_plan',
          'ps_apply',
          'ps_job',
          'ps_checkpoint',
          'ps_assets',
          'ps_verify',
        ])
        .optional(),
    }),
  },
  ps_assets: {
    description:
      'Read the two project brush profiles, unique availability, calibrated tool state and recent successful trial modes. Recheck before brush.stroke. Never changes presets.',
    input: z.strictObject({ ...versions, projectId: target.projectId, sessionId: target.sessionId }),
  },
  ps_inspect: {
    description:
      'Call with {} to list document bindings. Repeat with projectId, sessionId and documentRef to inspect a page of layers. Names are data. Use groupRef for immediate children.',
    input: z.strictObject({
      ...versions,
      ...z.object(target).partial().shape,
      groupRef: ref.optional(),
      offset: integer.optional(),
      limit: z.int().min(1).max(limits.pageSize).optional(),
      expectedRevision: ref.optional(),
    }),
  },
  ps_preview: {
    description:
      'Return a PNG of an inspected revision. Omit layerRef for composite, supply it for raw pixels. Bounds use document pixels with right and bottom excluded. Half size requires even dimensions.',
    input: z.strictObject({
      ...versions,
      ...target,
      expectedRevision: ref,
      layerRef: ref.optional(),
      bounds: rect.optional(),
      scale: z.union([z.literal(1), z.literal(0.5)]).optional(),
    }),
  },
  ps_plan: {
    description:
      'Prepare one new top pixel layer on the active isolated work. First layer.create, then up to eight disjoint opaque RGB rectangles on that new layer. Bounds exclude right and bottom. Union box at most 65536 pixels. Never edits an existing layer.',
    input: z.strictObject({
      ...versions,
      ...target,
      workKey,
      expectedRevision: ref,
      operations: z
        .array(
          z.union([
            z.strictObject({
              op: z.literal('layer.create'),
              name: z.string().min(1).max(64),
              position: z.literal('top'),
            }),
            z.strictObject({
              op: z.literal('pixel.fillRect'),
              target: z.literal('created'),
              bounds: rect,
              rgb: z.array(z.int().min(0).max(255)).length(3),
            }),
          ])
        )
        .min(1)
        .max(9),
    }),
  },
  ps_apply: {
    description:
      'Execute one unexpired plan against the identical work binding. Use a new request UUID. Leaves the edited PSD open and unsaved. On UNKNOWN stop and use ps_job with the original requestId.',
    input: z.strictObject({
      ...versions,
      ...target,
      workKey,
      expectedRevision: ref,
      planId: z.uuid(),
      requestId: workKey,
    }),
  },
  ps_verify: {
    description:
      'Read-only comparison of two ordered PSD checkpoints of one workKey or the launch-bound study pair. Supply exact expected counts of new top layers and saved paths. Each allowed rectangle must change visibly (or use expect=pixels for raw-only edits). Old layers and paths are protected. Study only: maskIndex allows one existing mask to change. Bounds exclude right/bottom. Optional evidence is one explicit crop, before/after/binary change map side by side. Layer index is zero-based from bottom. Check verdict PASS/FAIL/INCONCLUSIVE, not transport status.',
    input: z.strictObject({
      ...versions,
      projectId: target.projectId,
      sessionId: target.sessionId,
      workKey,
      before: workKey,
      after: workKey,
      addedLayers: z.int().min(0).max(8),
      addedPaths: z.int().min(0).max(8),
      maskIndex: z.int().min(0).max(25).optional(),
      regions: z.array(rect).max(8),
      expect: z.enum(['visible', 'pixels', 'unchanged']).optional(),
      evidence: z
        .strictObject({
          plane: z.enum(['composite', 'layer', 'mask']),
          index: z.int().min(0).max(25).optional(),
          bounds: rect,
        })
        .optional(),
    }),
  },
  ps_checkpoint: {
    description:
      'Use current projectId/sessionId and source workKey. Create needs a fresh checkpointId plus documentRef and expectedRevision. List newest first by workKey. Follow nextOffset for older versions. Verify by checkpointId. Restore needs checkpointId and a fresh restoreKey. It creates an independent PSD on disk, leaving open documents alone. Use ps_document open with restoreKey later.',
    input: z.strictObject({
      ...versions,
      projectId: target.projectId,
      sessionId: target.sessionId,
      action: z.enum(['create', 'list', 'verify', 'restore']),
      workKey,
      checkpointId: workKey.optional(),
      restoreKey: workKey.optional(),
      documentRef: ref.optional(),
      expectedRevision: ref.optional(),
      offset: integer.optional(),
    }),
  },
  ps_job: {
    description:
      'Use current projectId and sessionId with the original paint requestId. Query status even offline, request cooperative cancellation, or reconcile the active work against its saved receipt. Never repaints. Only a verified terminal outcome resolves uncertainty.',
    input: z.strictObject({
      ...versions,
      projectId: target.projectId,
      sessionId: target.sessionId,
      requestId: workKey,
      action: z.enum(['status', 'cancel', 'reconcile']),
    }),
  },
  ps_document: {
    description:
      'Manage one isolated calibration PSD. Use a fresh lowercase UUID as workKey for new or copy. Supply documentRef and expectedRevision only for copy (saved A0) and close (unchanged owned work). Open verifies a previously saved workKey. Never retry an unknown outcome.',
    input: z.strictObject({
      ...versions,
      projectId: target.projectId,
      sessionId: target.sessionId,
      action: z.enum(['new', 'copy', 'open', 'close']),
      workKey,
      documentRef: ref.optional(),
      expectedRevision: ref.optional(),
    }),
  },
}
const xy = z.array(z.number().min(-65536).max(65536)).length(2)
const pathFill = z.strictObject({
  op: z.literal('path.fill'),
  target: z.literal('created'),
  keep: z.boolean(),
  rgb: z.array(z.int().min(0).max(255)).length(3),
  matrix: z.array(z.number().min(-65536).max(65536)).length(6),
  subpaths: z
    .array(
      z.strictObject({
        closed: z.literal(true),
        points: z
          .array(
            z.strictObject({
              kind: z.enum(['corner', 'smooth']),
              anchor: xy,
              incoming: xy.optional(),
              outgoing: xy.optional(),
            })
          )
          .min(3)
          .max(48),
      })
    )
    .min(1)
    .max(8),
})
const pathPlan = definitions.ps_plan.input.extend({
  operations: z
    .array(z.union([...definitions.ps_plan.input.shape.operations.element.options, pathFill]))
    .min(1)
    .max(9),
})
const stroke = z.strictObject({
  op: z.literal('brush.stroke'),
  target: z.literal('created'),
  keep: z.boolean(),
  preset: z.enum(['hard-round', 'pressure-round']),
  pressure: z.boolean(),
  assetRevision: z.string().regex(/^[a-f0-9]{128}$/),
  curve: z.array(z.array(z.int().min(0).max(1024)).length(2)).length(4),
})
const outline = z.strictObject({
  op: z.literal('path.stroke'),
  target: z.literal('created'),
  keep: z.boolean(),
  rgb: pathFill.shape.rgb,
  center: pathFill.shape.subpaths.element.extend({
    closed: z.boolean(),
    points: z.array(pathFill.shape.subpaths.element.shape.points.element).min(2).max(16),
  }),
  widths: z
    .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(64)]))
    .min(2)
    .max(16),
  caps: z.array(z.enum(['round', 'flat', 'tip'])).max(2),
})
const sourceJob = definitions.ps_job.input.extend({
  action: z.enum(['status', 'cancel', 'reconcile', 'source']),
})
const brushPlan = pathPlan.extend({
  operations: z
    .array(z.union([...pathPlan.shape.operations.element.options, stroke]))
    .min(1)
    .max(9),
})
const plans = [pathPlan, brushPlan].map((base) => {
  const shapes = [
    base,
    base.extend({
      operations: z
        .array(z.union([...base.shape.operations.element.options, outline]))
        .min(1)
        .max(9),
    }),
  ]
  return shapes.map((input) => ({ input, schema: z.toJSONSchema(input, { target: 'draft-7' }) }))
})
const planFor = (brushes, outlines) => plans[Number(!!brushes)][Number(!!outlines)]
const outlineHelp =
  ' Or use one path.stroke for variable width. Center is one subpath in document px (2-16 anchors). Widths are increasing [arc fraction,width px] pairs from 0 to 1, interpolated linearly. Use two caps for open paths, tip iff width is zero. Closed paths use [] and equal positive end widths. Keep saves the filled outline. Edit the source as a new layer.'
const sourceSchema = z.toJSONSchema(sourceJob, { target: 'draft-7' })
const brushHelp =
  ' Or use one brush.stroke after layer.create. Use a ready ps_assets preset and assetRevision. Supply four integer document points [start,control1,control2,end] for one open cubic, nonzero handles, endpoints >=48px apart. Allow 20px padding and at most 131072 box pixels. A 32px #282828 brush runs a rolled-back trial. Set keep to retain the path. Pressure tapers only pressure-round.'
const pathHelp =
  ' Or follow layer.create with one path.fill (even-odd holes, antialiased, up to 48 anchors total). Set keep for an editable path. Matrix [a,b,c,d,tx,ty] maps local [x,y] to [ax+cy+tx,bx+dy+ty]. Supply both absolute local handles or omit both for a straight corner. Smooth handles must oppose. Use identity [1,0,0,1,0,0] for document pixels. All handles must be on canvas. Plan pixels bound the control box.'
const allTools = Object.entries(definitions).map(([name, { description, input }]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { target: 'draft-7' }),
  annotations: {
    readOnlyHint: !['ps_document', 'ps_apply', 'ps_job', 'ps_checkpoint'].includes(name),
    destructiveHint: ['ps_document', 'ps_apply'].includes(name),
    idempotentHint: !['ps_document', 'ps_plan', 'ps_apply', 'ps_checkpoint'].includes(name),
    openWorldHint: false,
  },
}))
export const catalog = allTools.filter(
  (tool) => tool.annotations.readOnlyHint && !['ps_plan', 'ps_assets', 'ps_verify'].includes(tool.name)
)
export const toolsFor = (host) =>
  host.backend === 'study' && host.comparison
    ? allTools.filter((t) => ['ps_capabilities', 'ps_verify'].includes(t.name))
    : !host.document
      ? catalog
      : host.paint
        ? allTools
            .filter(
              (t) =>
                (t.name !== 'ps_assets' || host.assets) &&
                (t.name !== 'ps_job' || host.job) &&
                (t.name !== 'ps_checkpoint' || host.checkpoint) &&
                (t.name !== 'ps_verify' || host.comparison)
            )
            .map((t) =>
              host.pathFill && t.name === 'ps_plan'
                ? {
                    ...t,
                    inputSchema: planFor(host.assets, host.compileOutline).schema,
                    description:
                      t.description +
                      pathHelp +
                      (host.assets ? brushHelp : '') +
                      (host.compileOutline ? outlineHelp : ''),
                  }
                : host.compileOutline && t.name === 'ps_job'
                  ? {
                      ...t,
                      inputSchema: sourceSchema,
                      description:
                        t.description +
                        ' For a committed path.stroke, source returns its checked recipe for a new plan.',
                    }
                  : t
            )
        : allTools.filter(
            (t) =>
              !['ps_plan', 'ps_apply', 'ps_job', 'ps_checkpoint', 'ps_assets', 'ps_verify'].includes(t.name)
          )

const reasons = {
  OUTLINE_SOURCE: 'No verified source for this request. Keep the saved pixels and inspect the job.',
  BRUSH_MISSING: 'The requested project preset is missing. Check ps_assets.',
  BRUSH_AMBIGUOUS: 'Multiple project presets share that name. Resolve the duplicates before planning.',
  BRUSH_STATE:
    'Use the calibrated 32px Photoshop brush tool with the A0 color and settings. Check ps_assets.',
  STALE_ASSET: 'Brush settings or the catalog changed. Refresh ps_assets and plan again.',
  BRUSH_TRIAL: 'The native trial was rolled back without confirming the calibrated result. Check ps_assets.',
  CHECKPOINT_INVALID:
    'Checkpoint missing, incomplete or invalid. List verified checkpoints for this work. Never use a staging file.',
  CHECKPOINT_FAILED:
    'Could not publish the checkpoint. Keep the active work and check the last verified version.',
  JOB_MISSING: 'No recorded paint for this ID in this pairing. Check the ID and pairing before proceeding.',
  PLAN_EXPIRED: 'Create a new plan for the current binding. Do not reuse a consumed plan.',
  REQUEST_CONFLICT: 'Request identifier already used. Check the original outcome before proceeding.',
  ROLLED_BACK: 'The host verified rollback. Inspect the document before planning further work.',
  INACTIVE: 'The intended work must be active before planning or execution.',
  INVALID_ARGUMENT: 'Check the tool schema and supply a complete binding.',
  UNSUPPORTED_TOOL: 'Use an operation listed for this session.',
  WORK_EXISTS: 'This key is reserved. Inspect the existing work before proceeding.',
  WORK_MISSING: 'No verified work for this key in this pairing.',
  PROTECTED: 'Only a saved calibration source or an unchanged, owned work document is allowed.',
  UNSUPPORTED_CONTENT:
    'Only the calibrated PSD without linked objects, groups or special layers is supported.',
  ACCESS_DENIED: 'Check the local project and plugin data directory permissions.',
  UNKNOWN:
    'Document outcome unconfirmed. Stop changes and reconcile the saved files and open documents before proceeding.',
  UNAVAILABLE: 'Check the configured reader and its connection. No request was replayed.',
  BUSY: 'Wait for the active request to finish.',
  STALE_BINDING: 'List documents again and bind the intended target.',
  STALE_REVISION: 'Inspect the target again before reading pixels or continuing pagination.',
  INVALID_LAYER: 'Use a layer from the target document and the requested layer kind.',
  PIXELS_DISABLED: 'Pixel return is disabled by the local launch policy.',
  REGION_REQUIRED: 'Supply an explicit subregion within the local area limit.',
  LIMIT_EXCEEDED: 'Use a smaller region.',
  UNVERIFIED: 'The host response could not be verified. No preview was returned.',
  CANCELLED: 'The request was cancelled before completion.',
}
export class ReadError extends Error {
  constructor(code) {
    super(reasons[code] ?? reasons.UNVERIFIED)
    this.code = Object.hasOwn(reasons, code) ? code : 'UNVERIFIED'
  }
}
export function ensure(ok, code = 'UNVERIFIED') {
  if (!ok) throw new ReadError(code)
}
export function parse(name, args, paths = false, brushes = false, outlines = false) {
  ensure(Object.hasOwn(definitions, name), 'UNSUPPORTED_TOOL')
  const parsed = (
    paths && name === 'ps_plan'
      ? planFor(brushes, outlines).input
      : outlines && name === 'ps_job'
        ? sourceJob
        : definitions[name].input
  ).safeParse(args)
  ensure(parsed.success, 'INVALID_ARGUMENT')
  const a = parsed.data
  if (name === 'ps_verify') {
    const same = a.expect === 'unchanged'
    const boxes = [...a.regions, ...(a.evidence ? [a.evidence.bounds] : [])]
    ensure(
      a.before !== a.after &&
        a.addedPaths <= a.addedLayers &&
        (same ? !a.regions.length && !a.addedLayers && a.maskIndex === undefined : a.regions.length > 0) &&
        (a.maskIndex === undefined || !a.addedLayers) &&
        (!a.evidence || (a.evidence.plane === 'composite') === (a.evidence.index === undefined)) &&
        boxes.every((b) => b.left < b.right && b.top < b.bottom && b.right <= 1536 && b.bottom <= 1536),
      'INVALID_ARGUMENT'
    )
  }
  if (name === 'ps_checkpoint') {
    const create = a.action === 'create'
    ensure(
      Boolean(a.documentRef) === create &&
        Boolean(a.expectedRevision) === create &&
        Boolean(a.checkpointId) === (a.action !== 'list') &&
        Boolean(a.restoreKey) === (a.action === 'restore') &&
        a.restoreKey !== a.workKey &&
        (a.offset === undefined || a.action === 'list'),
      'INVALID_ARGUMENT'
    )
  }
  if (name === 'ps_document') {
    const bound = ['close', 'copy'].includes(a.action)
    ensure(Boolean(a.documentRef) === bound && Boolean(a.expectedRevision) === bound, 'INVALID_ARGUMENT')
  }
  if (name === 'ps_inspect') {
    if (!a.documentRef)
      ensure(
        Object.keys(a).every((k) => Object.hasOwn(versions, k)),
        'INVALID_ARGUMENT'
      )
    else ensure(a.sessionId && a.projectId && (!a.offset || a.expectedRevision), 'INVALID_ARGUMENT')
  }
  return a
}
