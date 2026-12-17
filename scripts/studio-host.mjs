// CLI for the Adobe developer service. A single build can serve many projects.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { profile, pluginData, runtime } from '../adapters/identity.mjs'
import { readSmall, local } from '../adapters/store.mjs'
import { exists } from '../adapters/project-book.mjs'
import assert from 'node:assert/strict'
const root = resolve(runtime, '..')
const exec = promisify(execFile)
export async function connectStudio(
  pair,
  run,
  cli = process.env.PS_ATELIER_UXP_CLI || join(runtime, 'uxp-cli-src/packages/uxp-devtools-cli/src/uxp.js')
) {
  cli = resolve(cli)
  const { dir, info } = await profile(pair)
  assert.ok(info.project)
  const panel = join(dir, 'panel')
  await local(panel)
  const node = async (cwd, ...args) =>
    (await exec(process.execPath, args, { cwd, windowsHide: true, timeout: 55000 })).stdout
  const service = spawn(process.execPath, [cli, 'service', 'start'], {
    cwd: runtime,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  for (const p of [service.stdout, service.stderr]) p.on('data', (d) => (log = (log + d).slice(-8192)))
  try {
    for (let i = 0; i < 100; i++) {
      await wait(250)
      if (service.exitCode !== null) break
      if (!log.includes('PS(25.9.0) connected to service') || !log.includes('now running at port 14001'))
        continue
      const command = (op, ...args) => node(panel, cli, 'plugin', op, ...args)
      await command('validate')
      const loaded = await command('load', '--apps', 'PS')
      assert.match(loaded, /Plugin Load Success/)
      try {
        const data = await pluginData()
        let ready = false
        for (let j = 0; j < 50; j++) {
          await wait(200)
          try {
            const pub = JSON.parse(await readSmall(join(data, 'identity.json'), 2048))
            ready = pub.id === info.id && pub.server === info.server
            if (ready) break
          } catch {}
        }
        assert.ok(ready)
        if (!(await exists(join(dir, 'panel.pub')))) await node(root, 'scripts/panel.mjs', 'pair', pair)
        const pub = JSON.parse(await readSmall(join(data, 'identity.json'), 2048))
        assert.equal(pub.panel, (await readSmall(join(dir, 'panel.pub'), 64)).toString())
        return await run()
      } finally {
        await command('unload', '--apps', 'PS')
      }
    }
    throw Error('UXP_UNAVAILABLE')
  } finally {
    if (service.exitCode === null) service.kill()
  }
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [pair, cli] = process.argv.slice(2)
  await connectStudio(
    pair,
    async () => {
      console.log('Studio ready. Press Enter to unload.')
      process.stdin.resume()
      await new Promise((done) => {
        process.stdin.once('data', done)
        process.stdin.once('end', done)
        process.once('SIGINT', done)
      })
      process.stdin.pause()
    },
    cli
  )
}
