// Local transfer of already approved, trusted PSD bytes. The caller keeps a
// separate pin. No "latest" pointer, in-place upgrade, or guessed revision.
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { local, readSmall } from './store.mjs'
import { maxBytes, sha } from './edition.mjs'
import { ensure } from '../core/contracts.mjs'
const validate = (n) => ensure(/^[a-z][a-z0-9-]{0,39}\.(psd|json|png)$/.test(n), 'INVALID_MEMBER')
const read = async (dir, name) => readSmall(join(dir, name), maxBytes)
export async function saveArchive(root, files, { version = 2, afterFile } = {}) {
  await local(root)
  ensure(
    [1, 2].includes(version) && Object.keys(files).length <= 16 && files['master.psd'],
    'INVALID_ARCHIVE'
  )
  const id = randomUUID(),
    dir = join(root, id)
  await mkdir(dir)
  const items = {}
  let total = 0
  for (const [key, data] of Object.entries(files)) {
    validate(key)
    ensure(
      data.length > 0 && data.length <= maxBytes && (total += data.length) <= 4 * maxBytes,
      'OUT_OF_RANGE'
    )
    const hash = sha(data)
    await writeFile(join(dir, key), data, { flag: 'wx', flush: true })
    ensure(sha(await read(dir, key)) === hash)
    items[key] = version === 1 ? hash : { hash, size: data.length }
    if (afterFile) await afterFile(id, key)
  }
  const manifest = JSON.stringify({ version, items })
  const digest = sha(manifest)
  await writeFile(join(dir, 'COMMIT'), manifest, { flag: 'wx', flush: true })
  return { id, digest }
}
export async function openArchive(root, pin) {
  await local(root)
  ensure(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(pin.id), 'INVALID_ARCHIVE')
  const dir = join(root, pin.id)
  await local(dir)
  const bytes = await readSmall(join(dir, 'COMMIT'), 8192)
  ensure(sha(bytes) === pin.digest, 'STALE_REVISION')
  const { version, items } = JSON.parse(bytes)
  ensure(
    [1, 2].includes(version) && Object.keys(items).length <= 16 && items['master.psd'],
    'INVALID_ARCHIVE'
  )
  const files = {},
    missing = []
  let total = 0
  for (const [k, v] of Object.entries(items)) {
    validate(k)
    try {
      const data = await read(dir, k)
      ensure(data.length > 0 && (total += data.length) <= 4 * maxBytes)
      ensure(version === 1 ? sha(data) === v : data.length === v.size && sha(data) === v.hash)
      files[k] = data
    } catch {
      missing.push(k)
    }
  }
  if (missing.length) throw Object.assign(Error('MISSING_OR_CHANGED'), { missing })
  return { files, version }
}
