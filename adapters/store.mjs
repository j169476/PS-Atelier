import { lstat, open, realpath, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { ensure } from '../core/contracts.mjs'

const baseline = 'd02a62658153662f6d8af28b39419ef4d52552e41c84f76dfbcfefb09b02eabe'
const root = fileURLToPath(new URL('../runtime', import.meta.url))

export async function local(path) {
  ensure(!(await lstat(path)).isSymbolicLink() && (await realpath(path)) === resolve(path))
}
export async function readSmall(path, max) {
  await local(path)
  const f = await open(path, 'r')
  try {
    const stat = await f.stat()
    ensure(stat.isFile() && stat.size <= max && stat.nlink === 1)
    const bytes = Buffer.alloc(stat.size)
    ensure((await f.read(bytes)).bytesRead === stat.size)
    return bytes
  } finally {
    await f.close()
  }
}

// The developer supplies only a run identifier at launch. No path argument is
// accepted by the MCP contract. This fixture is a known product of the UI tests.
export async function projectStore(id, base = root) {
  ensure(/^a0-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id), 'INVALID_ARGUMENT')
  const dir = join(base, id)
  const target = join(dir, 'A0-manual.psd')
  async function verify() {
    await local(base)
    await local(dir)
    const bytes = await readSmall(target, 32 * 1024 * 1024)
    ensure(createHash('sha256').update(bytes).digest('hex') === baseline, 'STALE_BINDING')
    return bytes
  }
  await verify()
  return {
    projectId: 'a0-manual-' + baseline.slice(0, 12),
    readBaseline: verify,
    target,
    async request() {
      await verify()
      const work = await mkdtemp(join(base, 'read-'))
      await local(work)
      return { work, target }
    },
  }
}
