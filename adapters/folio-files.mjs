// Optional, operator-scoped exchange. No Photoshop path is an edit target.
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, lstat, realpath, unlink } from 'node:fs/promises'
import { demand } from '../core/studio.mjs'
import { digestFile, register, scanPSD } from './folio-store.mjs'

const reserved = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i
function parts(file, output) {
  demand(
    typeof file === 'string' && file.length <= 512 && (output ? /\.psd$/i : /\.(?:png|psd)$/i).test(file),
    'INVALID_FILE'
  )
  const names = file.split('/')
  for (const name of names) {
    demand(
      name && !name.startsWith('.') && !/[ .]$|[\\:*?"<>|\x00-\x1f]/.test(name) && !reserved.test(name),
      'INVALID_FILE'
    )
  }
  return names
}
async function checked(path, folder) {
  const s = await lstat(path)
  demand(
    !s.isSymbolicLink() &&
      (folder ? s.isDirectory() : s.isFile() && s.nlink === 1) &&
      !relative(path, await realpath(path)),
    'UNSAFE_PATH'
  )
}
export async function exchange(workspace) {
  demand(isAbsolute(workspace) && !/^[\\/]{2}/.test(workspace), 'INVALID_WORKSPACE')
  const root = resolve(workspace)
  await checked(root, true)
  async function target(file, output = false) {
    const names = parts(file, output)
    let dir = root
    await checked(dir, true)
    for (const name of names.slice(0, -1)) {
      dir = join(dir, name)
      await checked(dir, true)
    }
    const path = join(dir, names.at(-1))
    if (!output) await checked(path, false)
    else {
      const existing = await lstat(path).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      demand(!existing, 'OUTPUT_EXISTS')
    }
    return { dir, path }
  }
  return {
    root,
    // Do not relay absolute paths for unrelated desktop documents.
    desktopFile(path) {
      if (!path || !isAbsolute(path)) return null
      const file = relative(root, path)
      if (!file || file.startsWith('..' + sep) || file === '..' || isAbsolute(file)) return null
      return file.split(sep).join('/')
    },
    async open(file, sha, base, check) {
      const { path } = await target(file)
      const digest = await digestFile(path)
      demand(!sha || sha === digest, 'STALE_SOURCE')
      await target(file)
      return register(path, {
        sha: digest,
        base,
        beforeCommit: async () => {
          await target(file)
          demand((await digestFile(path)) === digest, 'STALE_SOURCE')
          await check()
        },
      })
    },
    preflight(file) {
      return target(file, true)
    },
    async publish(source, file, sha, check) {
      const { path, dir } = await target(file, true)
      const temp = join(dir, '.atelier-' + randomUUID() + '.tmp')
      await copyFile(source, temp, constants.COPYFILE_EXCL)
      let receipt
      try {
        demand((await digestFile(temp)) === sha, 'EXPORT_STORAGE')
        const { width, height, layers } = await scanPSD(temp)
        await target(file, true)
        check()
        // Same-directory no-replace publish. Sandboxed Windows and removable
        // drives can deny hard links. Recheck a fresh exclusive copy there.
        try {
          await link(temp, path)
        } catch (e) {
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(e.code)) throw e
          check()
          try {
            await copyFile(temp, path, constants.COPYFILE_EXCL)
            demand((await digestFile(path)) === sha, 'EXPORT_UNCONFIRMED')
          } catch (error) {
            if (error.code === 'EEXIST') throw error
            throw Error('EXPORT_UNCONFIRMED')
          }
        }
        receipt = { file, sha, width, height, layers: layers.length, verified: 'sha256+decoded-psd' }
      } finally {
        await unlink(temp).catch(() => {
          if (receipt) receipt.warning = 'TEMP_CLEANUP_FAILED'
        })
      }
      return receipt
    },
  }
}
