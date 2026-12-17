import { mkdtemp, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openArchive, saveArchive } from '../adapters/archive.mjs'
test('transfer requires a pinned, fully flushed set. A failed upgrade preserves the old version', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'atelier-'))
  const files = { 'master.psd': Buffer.from('test'), 'reference.png': Buffer.from('ref') }
  const old = await saveArchive(root, files, { version: 1 })
  const pin = await saveArchive(root, (await openArchive(root, old)).files)
  assert.deepEqual((await openArchive(root, pin)).files, files)
  await assert.rejects(openArchive(root, { ...pin, digest: old.digest }), { code: 'STALE_REVISION' })
  await writeFile(join(root, pin.id, 'reference.png'), 'oops')
  await assert.rejects(openArchive(root, pin), { missing: ['reference.png'] })
  await assert.rejects(saveArchive(root, { ...files, '../bad.psd': files['master.psd'] }))
  let id
  await assert.rejects(
    saveArchive(root, files, {
      afterFile: (key) => {
        id = key
        throw Error('interrupted')
      },
    })
  )
  await assert.rejects(openArchive(root, { ...pin, id }), { code: 'ENOENT' })
  assert.deepEqual((await openArchive(root, old)).files, files)
})
