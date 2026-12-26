import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PNG } from 'pngjs'
import { folioProtocol } from '../adapters/folio.mjs'
import { baseFor } from '../adapters/folio-store.mjs'

const run = promisify(execFile)
async function cli(...args) {
  const { stdout } = await run(process.execPath, ['scripts/folio.mjs', ...args], {
    windowsHide: true,
    timeout: 15000,
  })
  return JSON.parse(stdout)
}

test('local enrollment pins the selected bytes and output resolves both verified files', async (t) => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'folio-cli-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  async function create(...args) {
    const project = await cli(...args)
    const dir = baseFor(project.projectId)
    t.after(() => rm(dir, { recursive: true, force: true }))
    return project
  }
  const file = join(temp, '原画 copy.png')
  const image = new PNG({ width: 16, height: 16 })
  image.data.fill(255)
  const bytes = PNG.sync.write(image)
  await writeFile(file, bytes)
  const { sha } = await cli('hash', file)
  await assert.rejects(cli('enroll', file, sha), /Use atlas/)
  await assert.rejects(cli('open', file))
  await assert.rejects(cli('open', file, '0'.repeat(64)), /STALE_SOURCE/)
  const original = await create('open', file, sha)
  const { projectId, revision, source } = await create('enroll', file)
  assert.equal(source, sha)
  assert.notEqual(projectId, original.projectId)
  assert.deepEqual(await readFile(file), bytes)

  const host = await folioProtocol(projectId)
  const { sessionId } = (await host.call('ps_capabilities', {})).data
  const exportId = randomUUID()
  const { data } = await host.call('ps_export', { projectId, revision, sessionId, exportId })
  assert.ok(data.verified)
  assert.equal(data.paths, undefined)
  const out = await cli('output', projectId, exportId)
  assert.equal(out.path, join(baseFor(projectId), 'export-' + exportId))
  assert.deepEqual(out.files, data.files)
  assert.deepEqual(out.paths, { psd: join(out.path, 'master.psd'), png: join(out.path, 'print.png') })
  const copy = await create('enroll', out.paths.psd)
  assert.equal(copy.kind, 'native')
  assert.equal(copy.source, data.sha)
  for (const path of Object.values(out.paths)) {
    const saved = await readFile(path)
    await writeFile(path, 'changed')
    await assert.rejects(cli('output', projectId, exportId), /UNVERIFIED/)
    await writeFile(path, saved)
  }
})
