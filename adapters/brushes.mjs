import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { controls, kind, author, approximate, sample, classify, sheet } from './brush-sheet.mjs'
import { loadSet, digest } from './brush-library.mjs'
import { runningPhotoshop } from './uxp-service.mjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { nativeBatch } from './native-brushes.mjs'
import { demand, guide, label, uid, color } from '../core/studio.mjs'
import { rect, workKey } from '../core/contracts.mjs'

const short = z.string().trim().min(1).max(96)
const groupKey = z.string().regex(/^[0-9a-f]{16}$/)
const version = z.string().regex(/^[0-9a-f]{64}$/)
const source = z.enum(['external', 'photoshop'])
const index = z.int().min(0).max(19999)
const paging = { offset: z.int().min(0).max(20000).default(0), limit: z.int().min(1).max(12).default(6) }
const selection = {
  assetRevision: version,
  overrides: controls.optional(),
  pressure: z.boolean().default(true),
}
const commands = {
  ps_brush_groups: [
    'Get a bounded list of local brush groups. No file paths.',
    { source, assetRevision: version.optional(), ...paging },
  ],
  ps_brush_search: [
    'Search one group or a keyword. With neither, search the MCP folder or the attached external set.',
    {
      source,
      group: short.optional(),
      groupKey: groupKey.optional(),
      keyword: short.optional(),
      assetRevision: version.optional(),
      ...paging,
    },
  ],
  ps_brush_preview: [
    'Render 1–8 numbered strokes. Native samples use an isolated document. Author images accept no controls.',
    { source, ...selection, indices: z.array(index).min(1).max(8), author: z.boolean().default(false) },
  ],
  ps_brush_plan: [
    'Prepare one new Studio pixel layer with the chosen external tip. Use ps_preview then ps_apply.',
    {
      projectId: workKey,
      sessionId: workKey,
      revision: version,
      requestId: workKey,
      ...selection,
      index,
      name: label,
      stroke: uid,
      knots: guide,
      color,
      clip: rect.optional(),
    },
  ],
}
const shapes = Object.fromEntries(Object.entries(commands).map(([k, [, args]]) => [k, z.strictObject(args)]))
const norm = (s) => s.normalize('NFKC').toLowerCase()
function safe(s) {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 96)
}
function page(rows, { limit, offset }) {
  const end = offset + limit
  return { total: rows.length, rows: rows.slice(offset, end), ...(end < rows.length ? { next: end } : {}) }
}
function item(r, index, ps) {
  return {
    index,
    name: safe(r.name),
    group: safe(r.group),
    ...(ps
      ? { unique: r.unique }
      : { tip: kind(r), author: r.thumb, grain: r.grain, usage: r.usage && safe(r.usage) }),
  }
}
export function findBrushes(items, a, ps) {
  demand(!(a.groupKey && a.group), 'INVALID_ARGUMENT')
  const k = norm(a.keyword || ''),
    g = norm(a.group ?? (ps && !k ? 'MCP' : ''))
  const rows = []
  for (const [i, row] of items.entries()) {
    const group = norm(row.group)
    if (
      a.groupKey
        ? digest(row.group).slice(0, 16) !== a.groupKey
        : g && group !== g && !group.startsWith(g + '/')
    )
      continue
    if (k && ![row.name, row.usage || ''].some((v) => norm(v).includes(k))) continue
    rows.push(item(row, i, ps))
  }
  return page(rows, a)
}
export function brushProtocol({ slot, native = false, project, load = loadSet, batch = nativeBatch }) {
  demand(slot || native, 'NO_SOURCE')
  const standalone = !project,
    sessionId = randomUUID()
  const tools = [
    ...(project?.tools ?? [
      {
        name: 'ps_capabilities',
        description: 'Check enabled local brush sources.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ]),
  ]
  for (const [name, [description]] of Object.entries(commands)) {
    if ((standalone || project?.folio) && name === 'ps_brush_plan') continue
    tools.push({ name, description, inputSchema: z.toJSONSchema(shapes[name], { target: 'draft-7' }) })
  }
  let busy = false,
    frozen = false
  async function call(name, raw, signal) {
    const error = (code) => ({ data: { status: 'error', code } })
    if (busy) return error('BUSY')
    busy = true
    try {
      demand(!signal?.aborted, 'CANCELLED')
      const ok = (data, image) => ({ data: { status: 'ok', ...data }, ...(image ? { image } : {}) })
      const sources = [...(slot ? ['external'] : []), ...(native ? ['photoshop'] : [])]
      if (name === 'ps_capabilities') {
        const version = native ? await runningPhotoshop() : null
        const hostInfo = native
          ? {
              hostVersion: photoshopVersions.includes(version) ? version : null,
              supportedHostVersions: photoshopVersions,
              ...(version && !photoshopVersions.includes(version)
                ? { hostError: version === 'MULTIPLE_HOSTS' ? version : 'UNSUPPORTED_HOST' }
                : {}),
            }
          : {}
        if (project) {
          const result = await project.call(name, raw, signal)
          if (result.data.status === 'ok') Object.assign(result.data, { brushSources: sources }, hostInfo)
          if (project.folio && result.data.desktop)
            result.data.desktop.hostDetected = Boolean(hostInfo.hostVersion)
          return result
        }
        z.strictObject({}).parse(raw)
        return ok({
          backend: 'brushes',
          sessionId,
          sources,
          maxResults: 12,
          maxSamples: 8,
          nativeBlocked: frozen,
          ...hostInfo,
        })
      }
      if (!Object.hasOwn(shapes, name)) {
        if (project) return await project.call(name, raw, signal)
        return error('UNSUPPORTED_TOOL')
      }
      const a = shapes[name].parse(raw)
      const ps = a.source === 'photoshop'
      demand(ps ? native : slot, 'SOURCE_DISABLED')
      demand(!ps || !frozen, 'CHECK_HOST')
      if (name === 'ps_brush_preview' && ps) {
        demand(!a.author, 'NO_THUMBNAIL')
        demand(new Set(a.indices).size === a.indices.length, 'DUPLICATE_INDEX')
        const log = await batch({
          revision: a.assetRevision,
          indices: a.indices,
          over: { size: 28, ...a.overrides },
          pressure: a.pressure,
        })
        return ok(
          {
            source: 'photoshop',
            assetRevision: log.revision,
            hostVersion: log.host,
            restored: log.restored,
            originalsIntact: log.originalsIntact,
            rows: log.captures.map(({ effective, rgb, preset, group }, i) => ({
              name: safe(preset),
              group: safe(group),
              number: i + 1,
              index: a.indices[i],
              effective,
              suggestion: classify(rgb),
            })),
          },
          sheet(log.captures.map((c) => c.rgb))
        )
      }
      const set = ps ? await batch() : await load(slot)
      const info = {
        source: ps ? 'photoshop' : 'external',
        assetRevision: set.revision,
        ...(ps ? { ready: set.ready, hostVersion: set.host } : {}),
      }
      if (a.assetRevision) demand(a.assetRevision === set.revision, 'STALE_ASSET')
      if (name === 'ps_brush_groups') {
        const groups = new Map()
        for (const r of set.items) groups.set(r.group, (groups.get(r.group) ?? 0) + 1)
        return ok({
          ...info,
          ...page(
            [...groups].map(([g, count]) => ({ name: safe(g), groupKey: digest(g).slice(0, 16), count })),
            a
          ),
        })
      }
      if (name === 'ps_brush_search') return ok({ ...info, ...findBrushes(set.items, a, ps) })
      const indices = name === 'ps_brush_plan' ? [a.index] : a.indices
      demand(
        indices.every((i) => set.items[i]),
        'INVALID_INDEX'
      )
      demand(new Set(indices).size === indices.length, 'DUPLICATE_INDEX')
      demand(!a.author || (!Object.hasOwn(raw, 'pressure') && !a.overrides), 'STATIC_PREVIEW')
      const entries = await set.selected(indices)
      demand(!signal?.aborted, 'CANCELLED')
      if (name === 'ps_brush_plan') {
        demand(project && !project.folio, 'NEED_PROJECT')
        const { brush } = approximate(entries[a.index], a.overrides, a.pressure, a.stroke, a.color)
        const result = await project.call(
          'ps_plan',
          {
            projectId: a.projectId,
            sessionId: a.sessionId,
            revision: a.revision,
            requestId: a.requestId,
            edit: {
              kind: 'paint',
              layers: [
                {
                  name: a.name,
                  steps: [{ ...brush, type: 'ink', knots: a.knots, ...(a.clip ? { clip: a.clip } : {}) }],
                },
              ],
            },
          },
          signal,
          async () => demand((await load(slot)).revision === a.assetRevision, 'STALE_ASSET')
        )
        if (result.data.status === 'ok') result.data.brush = { ...info, index: a.index, approximate: true }
        return result
      }
      const pixels = []
      const rows = indices.map((index, i) => {
        const row = entries[index],
          meta = { number: i + 1, ...item(row, index, false) }
        if (a.author) {
          pixels.push(author(row))
          return meta
        }
        const { brush, values } = approximate(row, a.overrides, a.pressure)
        const rgb = sample(brush)
        pixels.push(rgb)
        return { ...meta, effective: values, suggestion: classify(rgb) }
      })
      return ok({ ...info, view: a.author ? 'author' : 'studio-approximation', rows }, sheet(pixels))
    } catch (e) {
      if (['UNKNOWN_NATIVE_RESULT', 'BRUSH_RESTORE', 'DOCUMENT_DRIFT', 'HOST_UNVERIFIED'].includes(e.message))
        frozen = true
      return error(
        e instanceof z.ZodError
          ? 'INVALID_ARGUMENT'
          : /^[A-Z_]{2,48}$/.test(e.message)
            ? e.message
            : 'BRUSH_UNAVAILABLE'
      )
    } finally {
      busy = false
    }
  }
  return { tools, call }
}
