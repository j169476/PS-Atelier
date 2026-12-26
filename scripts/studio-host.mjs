// CLI for the Adobe developer service. A single build can serve many projects.
import { join, resolve } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { profile, panelIdentity, panelPin } from '../adapters/identity.mjs'
import { withPhotoshopPlugin } from '../adapters/uxp-service.mjs'
import { local } from '../adapters/store.mjs'
import { exists } from '../adapters/project-book.mjs'
import assert from 'node:assert/strict'

export async function connectStudio(pair, run, cli) {
  const { dir, info } = await profile(pair)
  assert.ok(info.project)
  const panel = join(dir, 'panel')
  await local(panel)
  const path = join(dir, 'panel.pub')
  const pin = (await exists(path)) ? await panelPin(dir) : null
  return withPhotoshopPlugin(
    panel,
    async (version) => {
      for (let j = 0; j < 50; j++) {
        await wait(200)
        let identity
        try {
          identity = await panelIdentity(info, version)
        } catch (e) {
          if (e instanceof SyntaxError) continue // UXP may still be writing.
          throw e
        }
        if (!identity) continue
        if (!pin) await writeFile(path, JSON.stringify(identity), { flag: 'wx' })
        assert.deepEqual(identity, await panelPin(dir))
        return await run(version)
      }
      throw Error('PANEL_NOT_READY')
    },
    {
      cli,
      beforeLoad(version) {
        if (pin && pin.host !== version) throw Error('PANEL_HOST_MISMATCH')
      },
    }
  )
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [pair, cli] = process.argv.slice(2)
  await connectStudio(
    pair,
    async (version) => {
      console.log('Studio ready on Photoshop ' + version + '. Press Enter to unload.')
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
