import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, writeFile, rename, realpath } from 'node:fs/promises'
import { join, extname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtime } from './identity.mjs'
import { readSmall, local } from './store.mjs'
import { demand } from '../core/studio.mjs'
import { z } from 'zod'

export const digest = (b) => createHash('sha256').update(b).digest('hex')
const parser = fileURLToPath(new URL('./brushset.py', import.meta.url))
const max = 64 * 1024 * 1024
const label = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)
const config = z.strictObject({
  file: z.string().max(4096),
  mount: z.uuid(),
  tags: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.string().trim().min(1).max(40)),
})
function pathFor(id, base) {
  return join(base, 'brushes-' + label.parse(id) + '.local')
}
function validatePath(file) {
  demand(
    isAbsolute(file) && !/^[/\\]{2}/.test(file) && extname(file).toLowerCase() === '.brushset',
    'INVALID_SOURCE'
  )
}
export function parseSet(bytes, indices = []) {
  return new Promise((resolve, reject) => {
    const p = spawn(
      process.platform === 'win32' ? 'python' : 'python3',
      ['-I', '-B', parser, ...indices.map(String)],
      { windowsHide: true, timeout: 18000, stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const parts = []
    let count = 0
    const bad = () => reject(Error('INVALID_BRUSHSET'))
    p.on('error', () => reject(Error('PYTHON_UNAVAILABLE')))
    p.stdout.on('data', (b) => {
      count += b.length
      if (count > 40 * 1024 * 1024) p.kill()
      else parts.push(b)
    })
    p.on('close', (code) => {
      if (code !== 0) return bad()
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')))
      } catch {
        bad()
      }
    })
    p.stdin.on('error', bad)
    p.stdin.end(bytes)
  })
}
async function save(id, value, base) {
  await mkdir(base, { recursive: true })
  await local(base)
  const dest = pathFor(id, base),
    tmp = dest + '-' + randomUUID() + '.local'
  await writeFile(tmp, JSON.stringify(config.parse(value)), { flag: 'wx', mode: 0o600, flush: true })
  await rename(tmp, dest)
}
async function configFor(id, base) {
  await local(base)
  const conf = config.parse(JSON.parse(await readSmall(pathFor(id, base), 512 * 1024)))
  validatePath(conf.file)
  return conf
}
export async function mount(id, file, base = runtime) {
  label.parse(id)
  validatePath(file)
  const resolved = await realpath(file)
  validatePath(resolved)
  const pack = await parseSet(await readSmall(resolved, max))
  await save(id, { file: resolved, mount: randomUUID(), tags: {} }, base)
  return { slot: id, group: pack.group, count: pack.items.length }
}
// Never keep a copy of the archive or accept a filesystem path over MCP.
export async function loadSet(id, base = runtime) {
  const conf = await configFor(id, base)
  const bytes = await readSmall(conf.file, max)
  const hash = digest(bytes),
    revision = digest(conf.mount + hash + JSON.stringify(conf.tags))
  const pack = await parseSet(bytes)
  const decorate = (row, n) => ({ ...row, group: pack.group, usage: conf.tags[digest(hash + '#' + n)] })
  return {
    ...pack,
    revision,
    items: pack.items.map(decorate),
    selected: async (indices) => (await parseSet(bytes, indices)).items.map(decorate),
  }
}
export async function tag(id, revision, n, text, base = runtime) {
  const conf = await configFor(id, base),
    bytes = await readSmall(conf.file, max)
  const hash = digest(bytes)
  demand(digest(conf.mount + hash + JSON.stringify(conf.tags)) === revision, 'STALE_ASSET')
  const { items } = await parseSet(bytes)
  demand(Number.isInteger(n) && n >= 0 && n < items.length, 'INVALID_INDEX')
  const key = digest(hash + '#' + n)
  if (text) conf.tags[key] = text
  else delete conf.tags[key]
  await save(id, conf, base)
}
