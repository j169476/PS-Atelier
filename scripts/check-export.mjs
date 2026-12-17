import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { decodeEdition, sha } from '../adapters/edition.mjs'

export async function checkExport({ call, caps, results }) {
  for (let i = 0; i < 36 && !caps.available; i++) {
    await delay(400)
    caps = await call('ps_capabilities')
  }
  assert.ok(caps.available && caps.exportEnabled)
  const { projectId, sessionId, revision } = caps
  const binding = { projectId, sessionId, revision }
  const files = []
  for (const format of ['psd', 'png']) {
    const request = { ...binding, format, action: 'create', exportId: randomUUID() }
    console.log('Export', format, request.exportId)
    await call('ps_export', { ...request, path: 'x' }, 'INVALID_ARGUMENT')
    await call('ps_export', { ...request, sessionId: randomUUID() }, 'STALE_BINDING')
    await call(
      'ps_export',
      { ...request, revision: (revision[0] === '0' ? '1' : '0') + revision.slice(1) },
      'STALE_REVISION'
    )
    const made = await call('ps_export', request)
    assert.ok(made.verified && made.reopened && !made.replayed)
    assert.equal(made.format, format)
    const bytes = await readFile(made.path)
    assert.equal(sha(bytes), made.sha256)
    const verified = await call('ps_export', { ...request, action: 'verify' })
    assert.equal(verified.sha256, made.sha256)
    const repeated = await call('ps_export', request)
    assert.equal(repeated.path, made.path)
    assert.equal(repeated.replayed, true)
    await call('ps_export', { ...request, format: format === 'psd' ? 'png' : 'psd' }, 'REQUEST_CONFLICT')
    files.push(bytes)
    results.push(made)
    console.log(
      made.format,
      made.width,
      made.height,
      made.layers,
      made.groups,
      made.paths,
      made.profile,
      made.reopened
    )
  }
  assert.equal(sha(files[0]), revision)
  const { png } = decodeEdition(files[0])
  assert.equal(sha(files[1]), sha(png))
  assert.deepEqual(PNG.sync.read(files[1]).data, PNG.sync.read(png).data)
  return caps
}
