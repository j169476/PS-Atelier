import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { z } from 'zod'
import nacl from 'tweetnacl'
import { ensure } from '../core/contracts.mjs'
import { legacyVersion, photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { projectStore, readSmall, local } from './store.mjs'

export const runtime = fileURLToPath(new URL('../runtime/', import.meta.url))
export const pluginId = 'local.psatelier.reader'
export const port = 43186
export async function pluginData(version, plugin = pluginId) {
  ensure(photoshopVersions.includes(version), 'UNSUPPORTED_HOST')
  ensure(typeof plugin === 'string' && /^local\.psatelier\.[a-z0-9]+$/.test(plugin))
  const base = await realpath(process.env.APPDATA)
  return join(
    base,
    'Adobe',
    'UXP',
    'PluginsStorage',
    'PHSP',
    version.split('.')[0],
    'Developer',
    plugin,
    'PluginData'
  )
}
// Offline QA can run after Photoshop exits. Locate one named receipt, and
// require its recorded version to agree with the folder where UXP saved it.
export async function pluginReport(plugin, name) {
  ensure(/^[a-zA-Z0-9-]+\.json$/.test(name))
  const matches = []
  for (const version of photoshopVersions) {
    const folder = await pluginData(version, plugin)
    try {
      await local(folder)
      const log = JSON.parse(await readSmall(join(folder, name), 65536))
      const host = plugin === 'local.psatelier.live' && log.host === undefined ? legacyVersion : log.host
      ensure(host === version, 'STALE_BINDING')
      matches.push({ folder, log })
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  ensure(matches.length === 1, 'STALE_BINDING')
  return matches[0]
}
export const publicKey = z.string().regex(/^[a-f0-9]{64}$/)
const panelBinding = z.strictObject({ host: z.enum(photoshopVersions), panel: publicKey })

export async function panelPin(dir) {
  const raw = (await readSmall(join(dir, 'panel.pub'), 256)).toString()
  // Before dual-host support this file was exactly one public key, always for PS 2024.
  if (raw.length === 64) return { host: legacyVersion, panel: publicKey.parse(raw) }
  return panelBinding.parse(JSON.parse(raw))
}

// Match the newly built panel's ID and server key, never the newest file on disk.
export async function panelIdentity(info, version, folder) {
  ensure(photoshopVersions.includes(version), 'UNSUPPORTED_HOST')
  const data = folder ?? (await pluginData(version))
  let raw
  try {
    raw = JSON.parse(await readSmall(join(data, 'identity.json'), 2048))
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
  if (raw.id !== info.id || raw.server !== info.server) return null
  const identity = z
    .strictObject({
      id: z.literal(info.id),
      server: z.literal(info.server),
      panel: publicKey,
      host: z.literal(version).optional(),
    })
    .parse(raw)
  ensure((identity.host ?? legacyVersion) === version && identity.panel !== info.server, 'STALE_BINDING')
  return { host: version, panel: identity.panel }
}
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
  const { panel: pin, host: hostVersion } = await panelPin(dir)
  const data = await pluginData(hostVersion)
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
    work = await workspace({ dir, data, store, pair: id, secret })
  }
  return {
    id,
    hostVersion,
    store,
    ...(project ? { project: true, dir, data } : {}),
    ...(edition ? { edition: true, dir, data } : {}),
    ...(retouch ? { retouch: true, dir, data } : {}),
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
