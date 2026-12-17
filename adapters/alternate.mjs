// Offline interoperability harness. Deliberately not registered in the MCP
// server. All tool names and wire fields here belong to a synthetic peer.
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ReadError, ensure, rect, limits } from '../core/contracts.mjs'
import { area, height, width, intersection } from '../core/pixels.mjs'

const names = z.enum(['capture', 'pixels', 'mark', 'result'])
const schema = z.strictObject({
  protocol: z.literal(1),
  localOnly: z.literal(true),
  silent: z.literal(true),
  coordinates: z.literal('document-px'),
  encoding: z.literal('rgba8-straight-srgb'),
  history: z.boolean(),
  operations: z.array(names).max(4),
})
export function inspectTrial(description, alias = 'capture') {
  const check = schema.safeParse(description)
  if (!check.success)
    return { accepted: false, fields: [...new Set(check.error.issues.map((i) => i.path[0] ?? 'schema'))] }
  const { operations, history } = check.data
  if (new Set(operations).size !== operations.length) return { accepted: false, fields: ['operations'] }
  if (!['capture', 'pixels'].includes(alias) || !operations.includes(alias))
    return { accepted: false, fields: ['capture'] }
  const missing = []
  if (!history) missing.push('history')
  for (const op of ['mark', 'result']) if (!operations.includes(op)) missing.push(op)
  return { accepted: true, preview: alias, pressure: false, stamp: !missing.length, missing }
}

// The peer never sees an object owned by the reader. Late replies are ignored.
export async function boundedCall(peer, name, args, ms, signal) {
  ensure(Number.isInteger(ms) && ms > 0 && ms <= 30000, 'INVALID_ARGUMENT')
  ensure(!signal?.aborted, 'CANCELLED')
  let timer, abort
  try {
    const stop = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ReadError('UNAVAILABLE')), ms)
      abort = () => reject(new ReadError('CANCELLED'))
      signal?.addEventListener('abort', abort, { once: true })
    })
    return await Promise.race([stop, peer.call(name, structuredClone(args))])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

const result = z.strictObject({
  key: z.string(),
  version: z.string(),
  layer: z.string().nullable(),
  box: rect.nullable(),
  rgba: z.instanceof(Uint8Array),
})
export function trialReader(peer, approved, { alias = 'capture', ms = 1000 } = {}) {
  const pin = structuredClone(approved)
  function match() {
    const caps = inspectTrial(peer.catalog, alias)
    ensure(caps.accepted, 'UNSUPPORTED_TOOL')
    ensure(peer.projectId === pin.projectId && peer.snapshot.key === pin.doc.key, 'STALE_BINDING')
    ensure(same(peer.snapshot, pin.doc), 'STALE_REVISION')
    return caps
  }
  match()
  return {
    backend: 'mock',
    projectId: pin.projectId,
    evidence: 'synthetic',
    async status() {
      match()
      return { available: true, version: null }
    },
    async list() {
      match()
      return [structuredClone(pin.doc)]
    },
    async read(doc, layer, bounds, signal) {
      const caps = match()
      ensure(same(doc, pin.doc), 'STALE_REVISION')
      if (layer)
        ensure(
          pin.doc.layers.some((l) => same(l, layer)),
          'STALE_BINDING'
        )
      ensure(
        rect.safeParse(bounds).success &&
          width(bounds) > 0 &&
          height(bounds) > 0 &&
          area(bounds) <= limits.sourcePixels &&
          bounds.right <= doc.width &&
          bounds.bottom <= doc.height,
        'INVALID_ARGUMENT'
      )
      const query = {
        key: doc.key,
        version: doc.version,
        layer: layer?.key ?? null,
        box: structuredClone(bounds),
      }
      const expected = layer ? layer.bounds && intersection(bounds, layer.bounds) : bounds
      const response = await boundedCall(peer, caps.preview, query, ms, signal)
      match()
      const parsed = result.safeParse(response)
      ensure(parsed.success)
      const r = parsed.data
      ensure(r.key === query.key && r.layer === query.layer, 'STALE_BINDING')
      ensure(r.version === query.version, 'STALE_REVISION')
      ensure(same(r.box, expected) && r.rgba.length === (expected ? area(expected) * 4 : 0))
      const frame = { documentKey: r.key, version: r.version, layerKey: r.layer, sourceBounds: expected }
      return expected
        ? {
            ...frame,
            level: 0,
            width: width(expected),
            height: height(expected),
            components: 4,
            bytes: new Uint8Array(r.rgba),
          }
        : { ...frame, empty: true }
    },
  }
}
