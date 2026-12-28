import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, realpath, writeFile, readdir, rm, mkdir, link, symlink } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { register, digestFile } from '../adapters/folio-store.mjs'
import { folioProtocol } from '../adapters/folio.mjs'
import { exchange } from '../adapters/folio-files.mjs'

const bind = ({ projectId, revision, sessionId }) => ({ projectId, revision, sessionId })
async function setup(t, enabled = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'folio-exchange-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'studio'),
    base = join(root, 'projects')
  await mkdir(workspace)
  const file = '调色.png',
    path = join(workspace, file)
  await writeFile(path, PNG.sync.write({ width: 80, height: 64, data: Buffer.alloc(80 * 64 * 4, 155) }))
  const f = await register(path, { base })
  const host = await folioProtocol(f.projectId, { base, workspace: enabled ? workspace : undefined })
  const call = async (name, args = {}) => (await host.call('ps_' + name, args)).data
  const initial = await call('capabilities')
  return { workspace, base, file, path, call, initial, b: bind(initial), sha: f.source, root }
}
test('document switches isolate plans and preserve source identity across export and reconnect', async (t) => {
  const { workspace, base, file, path, call, initial, b, sha } = await setup(t)
  assert.equal(initial.isolated.sourceName, file)
  assert.equal(initial.desktop.writeTarget, false)
  assert.equal((await call('document', { ...b, action: 'desktop' })).code, 'NATIVE_DISABLED')
  const requestId = randomUUID(),
    edits = [{ type: 'empty', name: 'Line' }]
  const invalid = await call('plan', { ...b, edits, requestId: 'request-1' })
  assert.equal(invalid.field, 'requestId')
  assert.equal(invalid.expected, 'UUID')
  const before = await call('plan', { ...b, requestId, edits })
  const next = await call('document', { ...b, action: 'open', file, sha })
  assert.equal(next.width, 80)
  assert.notEqual(b.projectId, next.projectId)
  assert.notEqual(next.sessionId, b.sessionId)
  assert.equal((await call('apply', { ...b, requestId, planId: before.planId })).code, 'STALE_BINDING')
  const other = bind(next)
  assert.equal((await call('document', { ...other, action: 'status' })).copies.length, 2)
  const plan = await call('plan', { ...other, requestId, edits })
  const done = await call('apply', { ...other, requestId, planId: plan.planId })
  assert.equal(done.outcome, 'committed')
  const out = '画稿.psd'
  const result = await call('export', { ...bind(done), exportId: randomUUID(), file: out })
  assert.equal(result.verified, true, JSON.stringify(result))
  assert.equal(result.published.sha, await digestFile(join(workspace, out)))
  assert.equal(result.published.layers, 3)
  assert.equal(
    (await call('export', { ...bind(done), exportId: randomUUID(), file: out })).code,
    'OUTPUT_EXISTS'
  )
  const opened = await call('document', { ...bind(done), action: 'open', file: out, sha: result.sha })
  assert.equal(opened.kind, 'native')
  assert.equal(opened.layers, 3)
  const back = await call('document', { ...bind(opened), action: 'select', targetId: b.projectId })
  assert.equal(back.revision, b.revision)
  assert.notEqual(back.sessionId, b.sessionId)
  assert.equal((await call('inspect', b)).code, 'STALE_BINDING')
  assert.equal(await digestFile(path), sha)
  const fresh = await folioProtocol(done.projectId, { base })
  assert.equal((await fresh.call('ps_capabilities', {})).data.isolated.sourceName, file)
})
test('operator scope is optional, denies arbitrary copies, links, traversal and stale files', async (t) => {
  const disabled = await setup(t, false)
  assert.equal(
    (await disabled.call('document', { ...disabled.b, action: 'open', file: disabled.file })).code,
    'WORKSPACE_DISABLED'
  )
  assert.equal(
    (await disabled.call('export', { ...disabled.b, file: 'test.psd', exportId: randomUUID() })).code,
    'WORKSPACE_DISABLED'
  )
  const { workspace, base, file, path, call, b, root } = await setup(t)
  const open = (file, extra = {}) => call('document', { ...b, action: 'open', file, ...extra })
  for (const bad of [
    '../x.png',
    'a//b.png',
    '/x.png',
    'D:/x.png',
    'x.png:secret.png',
    'dir\\x.png',
    '.git/f.png',
    'con.png',
    'a.txt',
  ])
    assert.equal((await open(bad)).code, 'INVALID_FILE', bad)
  assert.equal((await open(file, { sha: '0'.repeat(64) })).code, 'STALE_SOURCE')
  assert.equal(
    (await call('document', { ...b, action: 'select', targetId: randomUUID() })).code,
    'UNKNOWN_COPY'
  )
  await writeFile(join(workspace, 'broken.psd'), 'invalid')
  assert.equal((await open('broken.psd')).status, 'error')
  assert.equal((await readdir(base)).length, 1)
  const x = await exchange(workspace)
  assert.equal(x.desktopFile(path), file)
  assert.equal(x.desktopFile(join(root, 'outside.psd')), null)
  await assert.rejects(
    x.open(file, undefined, base, () => {
      throw Error('CANCELLED')
    }),
    /CANCELLED/
  )
  assert.equal((await readdir(base)).length, 1)
  for (const [name, fn] of [
    ['hard.png', link],
    ['other.png', symlink],
  ]) {
    try {
      await fn(path, join(workspace, name))
    } catch (e) {
      if (e.code === 'EPERM') continue
      throw e
    }
    assert.equal((await open(name)).code, 'UNSAFE_PATH')
  }
})
