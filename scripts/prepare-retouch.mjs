import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { runtime } from '../adapters/identity.mjs'
import { readSmall } from '../adapters/store.mjs'
import { ensure, rect } from '../core/contracts.mjs'
import { retouchLayer } from '../core/drawing/retouch.mjs'
import { documentPSD, fingerprint, layerFor } from '../adapters/retouch-psd.mjs'
import { auditLive } from './audit-live.mjs'

const byte = z.int().min(0).max(255)
const layer = { id: z.int().positive(), group: z.int().positive(), region: rect }
const light = z.strictObject({ ...layer, tint: z.tuple([byte, byte, byte]) })
const offset = z.int().min(-36).max(36)
const spec = z.strictObject({
  source: z.string().regex(/^Atelier-[0-9]{13}$/),
  lights: z.tuple([light, light]),
  tip: z.strictObject({
    ...layer,
    protect: rect,
    seed: z.tuple([z.int().nonnegative(), z.int().nonnegative()]),
    shift: z.tuple([offset, offset]),
  }),
})
// Only the launcher can select a previously audited grouped Live run. No
// paths, layer selectors, patches or color values arrive from the MCP client.
export async function prepareRetouch(label, panel, disconnect) {
  ensure(/^[a-z0-9-]{1,48}$/.test(label))
  const raw = await readSmall(join(runtime, 'retouch-' + label + '.json'), 4096)
  const { source, lights, tip } = spec.parse(JSON.parse(raw))
  ensure(lights[0].group === lights[1].group && tip.group !== lights[0].group)
  ensure(new Set([...lights, tip].map((x) => x.id)).size === 3)
  const { audit, bytes } = await auditLive(label, source, { includeSource: true })
  const doc = documentPSD(bytes)
  const save = (name, bytes) => writeFile(join(panel, name), bytes, { flag: 'wx' })
  const targets = []
  for (const [i, entry] of [...lights, tip].entries()) {
    const { id, region: r } = entry
    const target = {
      ...entry,
      kind: i === 2 ? 'tip' : 'light',
      name: audit.layers.find((l) => l.id === id)?.name,
    }
    const l = layerFor(doc, target)
    const { left, top, right, bottom } = l
    ensure(
      r.left < r.right &&
        r.top < r.bottom &&
        r.right <= doc.width &&
        r.bottom <= doc.height &&
        (r.right - r.left) * (r.bottom - r.top) <= 65536
    )
    ensure((right - left) * (bottom - top) <= 524288)
    if (i < 2) ensure(r.left === left && r.top === top && r.right === right && r.bottom === bottom)
    const data = retouchLayer(l, target)
    const file = 'layer-' + id + '.rgba'
    await save(file, data)
    targets.push({ ...target, bounds: { left, top, right, bottom }, file, hash: fingerprint(data) })
  }
  await save('source.psd', bytes)
  return {
    version: 1,
    source: fingerprint(bytes),
    paths: audit.paths,
    groups: audit.groups.length,
    targets,
    disconnect,
  }
}
