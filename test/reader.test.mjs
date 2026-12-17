import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, mkdtemp, mkdir, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createReader } from '../core/reader.mjs'
import { limits, catalog } from '../core/contracts.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { projectStore, readSmall } from '../adapters/store.mjs'

const bounds = { left: 100, top: 408, right: 196, bottom: 464 }
const pass = (bytes) => bytes
async function setup(pixels = 'region', encode = pass) {
  const host = mockReader(),
    call = createReader({ host, pixels, encode })
  const {
    data: { projectId, sessionId, documents },
  } = await call('ps_inspect', {})
  const targets = documents.map(({ documentRef, observedRevision }) => ({
    projectId,
    sessionId,
    documentRef,
    expectedRevision: observedRevision,
  }))
  const [first, second] = targets
  const { data: doc } = await call('ps_inspect', first)
  const preview = { ...first, bounds, layerRef: doc.layers[0].layerRef }
  return { host, call, doc, first, second, preview }
}
function fails(result, code) {
  assert.equal(result.data.status, 'error')
  assert.equal(result.data.code, code)
  assert.deepEqual(result.data.appliedOps, [])
  assert.deepEqual(result.data.changedLayerRefs, [])
  assert.equal(result.image, undefined)
}

test('read-only tool catalog, strict schemas, explicit help and no write claims', async () => {
  const { call, first } = await setup()
  const { data } = await call('ps_capabilities', { help: 'ps_preview' })
  assert.equal(data.writeEnabled, false)
  assert.equal(data.photoshopConnected, false)
  assert.deepEqual(data.help, catalog[2])
  for (const tool of catalog) {
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.inputSchema.additionalProperties, false)
  }
  for (const input of [
    null,
    [],
    { path: 'secret' },
    { schemaVersion: 2 },
    { sessionId: first.sessionId },
    { documentRef: first.documentRef },
    { ...first, limit: 51 },
    { ...first, offset: 1, expectedRevision: undefined },
  ]) {
    fails(await call('ps_inspect', input), 'INVALID_ARGUMENT')
  }
  for (const name of ['__proto__', 'toString', 'ps_apply', 'batchPlay'])
    fails(await call(name, {}), 'UNSUPPORTED_TOOL')
})
test('same names are never used as identifiers, layers are document scoped, old sessions expire', async () => {
  const { call, first, second, preview, doc } = await setup()
  const other = (await call('ps_inspect', second)).data
  assert.equal(doc.name, other.name)
  assert.notEqual(doc.documentRef, other.documentRef)
  assert.notEqual(doc.layers[0].layerRef, other.layers[0].layerRef)
  fails(await call('ps_preview', { ...preview, ...second }), 'INVALID_LAYER')
  fails(await call('ps_preview', { ...preview, projectId: 'wrong' }), 'STALE_BINDING')
  fails(await (await setup()).call('ps_inspect', first), 'STALE_BINDING')
  assert.ok(doc.layers.every((l) => l.protected && !('key' in l)))
  assert.equal(doc.layers.at(-1).locks.all, true)
})
test('group pages, invalid raw targets and manual changes invalidate pagination and preview', async () => {
  const { host, call, first, doc, preview } = await setup()
  const page = { ...first, groupRef: doc.layers[1].layerRef, limit: 1 }
  const { data } = await call('ps_inspect', page)
  assert.equal(data.nextOffset, 1)
  assert.equal(data.total, 2)
  const text = await call('ps_inspect', { ...page, offset: 1 })
  assert.equal(text.data.layers[0].kind, 'text')
  for (const layerRef of [page.groupRef, text.data.layers[0].layerRef])
    fails(await call('ps_preview', { ...preview, layerRef }), 'INVALID_LAYER')
  fails(await call('ps_inspect', { ...first, groupRef: preview.layerRef }), 'INVALID_LAYER')
  const blank = await call('ps_preview', { ...preview, layerRef: data.layers[0].layerRef })
  assert.equal(blank.data.empty, true)
  assert.ok(blank.image.every((n) => n === 0))
  host.docs[0].layers[0].visible = false
  fails(await call('ps_inspect', { ...page, offset: 1 }), 'STALE_REVISION')
  fails(await call('ps_preview', preview), 'STALE_REVISION')
  host.docs.shift()
  fails(await call('ps_preview', preview), 'STALE_BINDING')
})
test('metadata policy stops before pixel access. Region policy blocks oversized, absent and invalid rectangles', async () => {
  for (const mode of ['none', 'region']) {
    const { host, call, preview } = await setup(mode)
    let reads = 0
    host.read = () => {
      reads++
    }
    if (mode === 'none') {
      fails(await call('ps_preview', preview), 'PIXELS_DISABLED')
      assert.equal((await call('ps_capabilities', {})).data.tools[2].enabled, false)
    } else {
      for (const b of [
        undefined,
        { left: 0, top: 0, right: 1024, bottom: 1024 },
        { ...bounds, right: 1024, bottom: 1024 },
      ]) {
        fails(await call('ps_preview', { ...preview, bounds: b }), 'REGION_REQUIRED')
      }
      for (const patch of [
        { left: -1 },
        { top: 8.5 },
        { right: 100 },
        { bottom: 1025 },
        { right: 101 },
        { x: 1 },
        { top: NaN },
      ]) {
        fails(
          await call('ps_preview', { ...preview, scale: 0.5, bounds: { ...bounds, ...patch } }),
          'INVALID_ARGUMENT'
        )
      }
    }
    assert.equal(reads, 0)
  }
})
test('maps pixels to the document at both scales without a fringe or a shifted crop', async () => {
  const { call, preview } = await setup()
  for (const scale of [1, 0.5]) {
    const { data, image } = await call('ps_preview', { ...preview, scale })
    assert.equal(data.width, 96 * scale)
    assert.equal(data.height, 56 * scale)
    assert.equal(data.transparentPadding, true)
    assert.equal(data.pixelToDocument.step, 1 / scale)
    const at = (x, y) => {
      const i = 4 * ((y - 408) * scale * data.width + (x - 100) * scale)
      return [...image.slice(i, i + 4)]
    }
    assert.deepEqual(at(116, 420), [224, 84, 48, 128])
    assert.deepEqual(at(178, 450), [224, 84, 48, 128])
    assert.deepEqual(at(180, 450), [0, 0, 0, 0])
    assert.deepEqual(at(114, 420), [0, 0, 0, 0])
  }
})
test('host unavailable, altered revision, corrupt frames, budget and private errors return no image', async () => {
  const { host, call, preview } = await setup()
  host.online = false
  assert.equal((await call('ps_capabilities', {})).data.available, false)
  fails(await call('ps_preview', preview), 'UNAVAILABLE')
  host.online = true
  const read = host.read.bind(host)
  for (const [patch, code] of [
    [{ version: '2' }, 'STALE_REVISION'],
    [{ documentKey: 'b' }, 'STALE_BINDING'],
    [{ layerKey: null }, 'STALE_BINDING'],
    [{ level: 1 }],
    [{ width: 3 }],
    [{ bytes: new Uint8Array(0) }],
    [{ sourceBounds: { ...bounds, left: 99 } }],
    [{ sourceBounds: null }],
  ]) {
    host.read = async (...args) => ({ ...(await read(...args)), ...patch })
    fails(await call('ps_preview', preview), code ?? 'UNVERIFIED')
  }
  host.read = () => {
    throw Error('private-path')
  }
  const result = await call('ps_preview', preview)
  fails(result, 'UNVERIFIED')
  assert.ok(!JSON.stringify(result).includes('private-path'))
  const huge = await setup('full', () => Buffer.alloc(limits.pngBytes + 1))
  fails(await huge.call('ps_preview', huge.preview), 'LIMIT_EXCEEDED')
  huge.host.docs[0].width++
  const { data } = await huge.call('ps_inspect', {})
  fails(
    await huge.call('ps_preview', {
      ...huge.preview,
      bounds: undefined,
      expectedRevision: data.documents[0].observedRevision,
    }),
    'LIMIT_EXCEEDED'
  )
})
test('overlap, cancellation and late responses never replay a request', async () => {
  const { host, call, preview } = await setup()
  const ctrl = new AbortController()
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  host.read = () => {
    reads++
    started.resolve()
    return pending.promise
  }
  const op = call('ps_preview', preview, ctrl.signal)
  await started.promise
  fails(await call('ps_preview', preview), 'BUSY')
  ctrl.abort()
  pending.resolve({})
  fails(await op, 'CANCELLED')
  fails(await call('ps_preview', preview, ctrl.signal), 'CANCELLED')
  assert.equal(reads, 1)
  assert.equal((await call('ps_inspect', {})).data.status, 'ok')
})
test('project port refuses traversal, changed fixtures and oversized input', async () => {
  for (const id of ['../', 'a0-../secret', 'C:/test', 'a0-' + randomUUID() + '/x'])
    await assert.rejects(projectStore(id), { code: 'INVALID_ARGUMENT' })
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'atelier-'))
  const id = 'a0-' + randomUUID()
  await mkdir(join(dir, id))
  const file = join(dir, id, 'A0-manual.psd')
  await writeFile(file, 'not a psd')
  await assert.rejects(readSmall(file, 1), { code: 'UNVERIFIED' })
  await assert.rejects(projectStore(id, dir), { code: 'STALE_BINDING' })
})
test('core imports only contracts, validation and hashing', async () => {
  for (const file of await readdir('core', { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue
    assert.ok(file.isFile())
    const code = await readFile(join(file.parentPath, file.name), 'utf8')
    for (const [, dep] of code.matchAll(/(?:from\s+|import\s*\(?\s*|require\s*\(\s*)['"]([^'"]+)['"]/g))
      assert.match(dep, /^(node:crypto|zod|\.\/(?:drawing\/)?[a-z]+(?:-[a-z]+)*\.mjs)$/)
  }
})
