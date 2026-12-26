import { join } from 'node:path'
import { withPhotoshopPlugin } from './uxp-service.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { runtime, pluginData } from './identity.mjs'
import { readSmall } from './store.mjs'
import { qaBundle } from '../scripts/resume-probe.mjs'
import { demand } from '../core/studio.mjs'
import { z } from 'zod'
import { controls } from './brush-sheet.mjs'

const query = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  indices: z.array(z.int().min(0).max(19999)).min(1).max(8),
  over: controls,
  pressure: z.boolean(),
  experiment: z.enum(['smudgeTool', 'wetBrushTool', 'pencilTool']).optional(),
})
// Use the local developer CLI only when explicitly enabled. Never stop another service.
export async function nativeBatch(request) {
  const spec = request === undefined ? {} : query.parse(request)
  return runNative(await qaBundle('swatch', spec), spec)
}
export async function runNative(id, spec, polls = 180, beforeLoad) {
  demand(/^lab-[a-f0-9-]{36}$/.test(id), 'UNKNOWN_TEST')
  const dir = join(runtime, id)
  const plugin = 'local.psatelier.q' + id.slice(4, 17).replaceAll('-', '')
  return withPhotoshopPlugin(
    dir,
    async (version) => {
      const data = await pluginData(version, plugin)
      for (let j = 0; j < polls; j++) {
        await wait(250)
        let log
        try {
          log = JSON.parse(await readSmall(join(data, 'report.json'), 12 * 1024 * 1024))
        } catch {
          continue
        }
        demand(log.host === version, 'HOST_UNVERIFIED')
        if (log.status === 'running') continue
        if (log.restored === false) throw Error('BRUSH_RESTORE')
        demand(log.originalsIntact === true, 'DOCUMENT_DRIFT')
        demand(log.status === 'captured', /^[A-Z_]{2,40}$/.test(log.error) ? log.error : 'NATIVE_FAILED')
        if (spec.indices) {
          demand(
            log.restored && log.captures.length === spec.indices.length && log.revision === spec.revision,
            'BRUSH_RESTORE'
          )
          for (const [k, cell] of log.captures.entries()) {
            const buf = await readSmall(join(data, 'cell-' + k + '.bin'), 256 * 96 * 3)
            demand(buf.length === 256 * 96 * 3, 'INVALID_CAPTURE')
            cell.rgb = buf
          }
        }
        return spec.ops ? { log, file: join(data, 'result.psd') } : log
      }
      throw Error('UNKNOWN_NATIVE_RESULT')
    },
    { beforeLoad }
  )
}
