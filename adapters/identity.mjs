import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { z } from 'zod'
import nacl from 'tweetnacl'
import { ensure } from '../core/contracts.mjs'
import { projectStore, readSmall, local } from './store.mjs'

export const runtime = fileURLToPath(new URL('../runtime/', import.meta.url))
export const pluginId = 'local.psatelier.reader'
export const port = 43186
export async function pluginData() {
  const base = await realpath(process.env.APPDATA)
  return join(base, 'Adobe', 'UXP', 'PluginsStorage', 'PHSP', '25', 'Developer', pluginId, 'PluginData')
}
export const publicKey = z.string().regex(/^[a-f0-9]{64}$/)
export function dpapi(mode, bytes) {
  ensure(process.platform === 'win32')
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = fileURLToPath(new URL('./dpapi.ps1', import.meta.url))
  return new Promise((resolve, reject) => {
    const child = execFile(
      shell,
      ['-NoProfile', '-NonInteractive', '-File', script, mode],
      { windowsHide: true, timeout: 10000, maxBuffer: 8192 },
      (error, result) => {
        if (error) return reject(Error('Windows key protection unavailable'))
        resolve(Buffer.from(result.trim(), 'base64'))
      }
    )
    child.stdin.on('error', () => reject(Error('Key exchange failed')))
    child.stdin.end(Buffer.from(bytes).toString('base64') + '\n')
  })
}
export async function profile(id) {
  ensure(id.startsWith('bridge-') && z.uuid().safeParse(id.slice(7)).success)
  const dir = join(runtime, id)
  const info = z
    .strictObject({
      id: z.literal(id),
      run: z.string(),
      server: publicKey,
      pixels: z.enum(['none', 'region', 'full']),
      documents: z.boolean().optional(),
      paint: z.boolean().optional(),
      pathFill: z.boolean().optional(),
      brushes: z.boolean().optional(),
      outlines: z.boolean().optional(),
      retouch: publicKey.optional(),
      edition: publicKey.optional(),
      project: z.literal(true).optional(),
    })
    .parse(JSON.parse(await readSmall(join(dir, 'profile.json'), 4096)))
  ensure(!info.edition || !info.retouch)
  if (info.project)
    ensure(
      info.run === 'studio' &&
        !info.retouch &&
        !info.edition &&
        !info.documents &&
        !info.paint &&
        info.pixels === 'region'
    )
  const store = info.project
    ? { projectId: id, readBaseline: async () => local(dir) }
    : info.edition
      ? await (await import('./edition.mjs')).editionStore(dir, info)
      : info.retouch
        ? await (await import('./retouch-store.mjs')).retouchStore(dir, info)
        : await projectStore(info.run)
  return { dir, info, store }
}
export async function credentials(
  id,
  pixels,
  documents = false,
  paint = false,
  retouch = false,
  edition = false,
  project = false
) {
  const { dir, info, store } = await profile(id)
  ensure(
    project === Boolean(info.project) &&
      (!project || (!documents && !paint && !retouch && !edition && pixels === 'region')),
    'ACCESS_DENIED'
  )
  ensure(
    edition === Boolean(info.edition) &&
      (!edition || (!documents && !paint && !retouch && pixels === 'none')),
    'ACCESS_DENIED'
  )
  ensure(retouch === Boolean(info.retouch) && (!retouch || (!documents && !paint)), 'ACCESS_DENIED')
  ensure(!documents || info.documents === true, 'ACCESS_DENIED')
  ensure(!paint || (documents && info.paint === true), 'ACCESS_DENIED')
  const rank = ['none', 'region', 'full']
  ensure(rank.includes(pixels) && rank.indexOf(pixels) <= rank.indexOf(info.pixels), 'PIXELS_DISABLED')
  const pin = publicKey.parse((await readSmall(join(dir, 'panel.pub'), 64)).toString())
  const secret = await dpapi('unprotect', await readSmall(join(dir, 'server.dpapi'), 4096))
  ensure(
    secret.length === 32 &&
      Buffer.from(nacl.box.keyPair.fromSecretKey(secret).publicKey).toString('hex') === info.server
  )
  if (edition) {
    const { seal } = await import('./edition.mjs')
    ensure(seal(secret, 'build', { id, program: store.program }) === info.edition, 'STALE_BINDING')
    await store.readBaseline()
  }
  if (retouch) {
    const { sign } = await import('./retouch-store.mjs')
    ensure(sign(secret, { id, program: store.program }) === info.retouch, 'STALE_BINDING')
    await store.readBaseline()
  }
  let work
  if (documents) {
    const { workspace } = await import('./workspace.mjs')
    work = await workspace({ dir, data: await pluginData(), store, pair: id, secret })
  }
  return {
    id,
    store,
    ...(project ? { project: true, dir, data: await pluginData() } : {}),
    ...(edition ? { edition: true, dir, data: await pluginData() } : {}),
    ...(retouch ? { retouch: true, dir, data: await pluginData() } : {}),
    port,
    secret,
    peer: Buffer.from(pin, 'hex'),
    pixels,
    work,
    paint,
    pathFill: paint && info.pathFill === true,
    brushes: paint && info.brushes === true,
    outlines: paint && info.outlines === true,
  }
}
