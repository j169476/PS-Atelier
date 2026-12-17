import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { runtime, pluginData } from './identity.mjs'
import { readSmall } from './store.mjs'
import { qaBundle } from '../scripts/resume-probe.mjs'
import { demand } from '../core/studio.mjs'
import { z } from 'zod'
import { controls } from './brush-sheet.mjs'

const exec = promisify(execFile)
// The machine operator can point at an existing CLI without vendoring it.
const cli = resolve(
  process.env.PS_ATELIER_UXP_CLI || join(runtime, 'uxp-cli-src/packages/uxp-devtools-cli/src/uxp.js')
)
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
export async function runNative(id, spec, polls = 180) {
  demand(/^lab-[a-f0-9-]{36}$/.test(id), 'UNKNOWN_TEST')
  // Windows MCP clients can omit CommonProgramFiles. Never trigger developer-mode setup here.
  demand(
    process.platform === 'win32' && (process.env.CommonProgramFiles || process.env.ProgramFiles),
    'UXP_ENVIRONMENT'
  )
  const common = process.env.CommonProgramFiles || join(process.env.ProgramFiles, 'Common Files')
  const env = { ...process.env, CommonProgramFiles: common }
  try {
    demand(
      JSON.parse(await readSmall(join(common, 'Adobe', 'UXP', 'Developer', 'settings.json'), 8192))
        .developer === true
    )
  } catch {
    throw Error('ENABLE_UXP_FIRST')
  }
  const dir = join(runtime, id)
  const data = join(
    dirname(dirname(await pluginData())),
    'local.psatelier.q' + id.slice(4, 17).replaceAll('-', ''),
    'PluginData'
  )
  let failed = false
  const service = spawn(process.execPath, [cli, 'service', 'start'], {
    cwd: runtime,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  service.on('error', () => {
    failed = true
  })
  let tail = ''
  for (const s of [service.stdout, service.stderr]) s.on('data', (d) => (tail = (tail + d).slice(-8192)))
  try {
    for (let i = 0; i < 90; i++) {
      await wait(250)
      if (failed || service.exitCode !== null) break
      if (!tail.includes('PS(25.9.0) connected to service') || !tail.includes('now running at port 14001'))
        continue
      const plugin = async (op, ...args) =>
        (
          await exec(process.execPath, [cli, 'plugin', op, ...args], {
            cwd: dir,
            env,
            windowsHide: true,
            timeout: 55000,
          })
        ).stdout
      await plugin('validate')
      demand((await plugin('load', '--apps', 'PS')).includes('Plugin Load Success'), 'PLUGIN_LOAD')
      try {
        for (let j = 0; j < polls; j++) {
          await wait(250)
          let log
          try {
            log = JSON.parse(await readSmall(join(data, 'report.json'), 12 * 1024 * 1024))
          } catch {
            continue
          }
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
      } finally {
        await plugin('unload', '--apps', 'PS')
      }
    }
    throw Error('UXP_UNAVAILABLE')
  } finally {
    if (service.exitCode === null) service.kill()
  }
}
