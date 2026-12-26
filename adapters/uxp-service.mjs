import { execFile, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { demand } from '../core/studio.mjs'
import { runtime } from './identity.mjs'
import { readSmall } from './store.mjs'

const exec = promisify(execFile)

// A capability query must not start Photoshop, a service or a plugin. This
// reports the running executable only. UXP is authoritative at operation time.
export async function runningPhotoshop() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return null
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const query = [
    '$p = @(Get-Process -Name Photoshop -ErrorAction SilentlyContinue)',
    'if ($p.Count -gt 1) { "MULTIPLE_HOSTS" }',
    'elseif ($p.Count -eq 1) { $v = $p[0].MainModule.FileVersionInfo',
    '"$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)" }',
  ].join('\n')
  try {
    const { stdout } = await exec(shell, ['-NoProfile', '-NonInteractive', '-Command', query], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024,
    })
    return stdout.trim() || null
  } catch {
    return null
  }
}

export function connectedPhotoshop(log) {
  if (!/now running at port 14001\b/.test(log)) return null
  const matches = [...log.matchAll(/\bPS\(([^)\r\n]+)\) connected to service\b/g)]
  if (!matches.length) return null
  demand(matches.length === 1, 'MULTIPLE_HOSTS')
  const version = matches[0][1]
  demand(photoshopVersions.includes(version), 'UNSUPPORTED_HOST')
  return version
}

// The CLI addresses all PS instances by the same app ID. Refuse ambiguous
// destinations, and only tear down the service and plugin we started.
export async function withPhotoshopPlugin(dir, run, { cli, beforeLoad } = {}) {
  const common =
    process.env.CommonProgramFiles ||
    (process.env.ProgramFiles && join(process.env.ProgramFiles, 'Common Files'))
  demand(process.platform === 'win32' && common, 'UXP_ENVIRONMENT')
  const env = { ...process.env, CommonProgramFiles: common }
  try {
    demand(
      JSON.parse(await readSmall(join(common, 'Adobe', 'UXP', 'Developer', 'settings.json'), 8192))
        .developer === true
    )
  } catch {
    throw Error('ENABLE_UXP_FIRST')
  }
  cli = resolve(
    cli || process.env.PS_ATELIER_UXP_CLI || join(runtime, 'uxp-cli-src/packages/uxp-devtools-cli/src/uxp.js')
  )
  const reported = await runningPhotoshop()
  demand(reported !== 'MULTIPLE_HOSTS', 'MULTIPLE_HOSTS')
  if (reported) demand(photoshopVersions.includes(reported), 'UNSUPPORTED_HOST')
  const service = spawn(process.execPath, [cli, 'service', 'start'], {
    cwd: runtime,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = '',
    failed = false
  service.on('error', () => {
    failed = true
  })
  for (const pipe of [service.stdout, service.stderr]) {
    pipe.on('data', (chunk) => {
      if (log.length < 65536) log += chunk
      else failed = true
    })
  }
  const plugin = async (op, ...args) =>
    (
      await exec(process.execPath, [cli, 'plugin', op, ...args], {
        cwd: dir,
        env,
        windowsHide: true,
        timeout: 55000,
      })
    ).stdout
  try {
    for (let i = 0; i < 100; i++) {
      await wait(250)
      if (failed || service.exitCode !== null) break
      const version = connectedPhotoshop(log)
      if (!version) continue
      const check = () =>
        demand(
          !failed &&
            service.exitCode === null &&
            (!reported || reported === version) &&
            connectedPhotoshop(log) === version,
          'HOST_UNVERIFIED'
        )
      check()
      await plugin('validate')
      check()
      await beforeLoad?.(version)
      demand((await plugin('load', '--apps', 'PS')).includes('Plugin Load Success'), 'PLUGIN_LOAD')
      try {
        check()
        const result = await run(version)
        check()
        return result
      } finally {
        await plugin('unload', '--apps', 'PS')
      }
    }
    throw Error('UXP_UNAVAILABLE')
  } finally {
    if (service.exitCode === null) service.kill()
  }
}
