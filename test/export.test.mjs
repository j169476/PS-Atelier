import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, realpath, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { exportProtocol } from '../adapters/export.mjs'
import { colorPNG, decodeEdition, editionStore, exportLayers, sha, verifyPNG } from '../adapters/edition.mjs'

test('RGB PNG includes the exact ICC and opaque pixels. Reject bad CRC, profile and samples', () => {
  const im = { width: 2, height: 1, data: Buffer.from([9, 32, 119, 255, 191, 53, 16, 255]) }
  const profile = randomBytes(512)
  const bytes = colorPNG(im, profile)
  verifyPNG(bytes, im, profile)
  assert.equal(bytes[25], 2)
  assert.deepEqual(PNG.sync.read(bytes).data, im.data)
  assert.throws(() => verifyPNG(bytes, im, Buffer.alloc(512)))
  assert.throws(() => verifyPNG(bytes, { ...im, data: Buffer.alloc(8) }, profile))
  const corrupt = Buffer.from(bytes)
  corrupt[41 + corrupt.readUInt32BE(33)] ^= 1
  assert.throws(() => verifyPNG(corrupt, im, profile))
})

test('master preparation rejects truncated, PSB, 16-bit and out-of-range headers', () => {
  const header = Buffer.alloc(26)
  header.write('8BPS')
  header.writeUInt16BE(1, 4)
  header.writeUInt32BE(64, 14)
  header.writeUInt32BE(64, 18)
  header.writeUInt16BE(8, 22)
  header.writeUInt16BE(3, 24)
  assert.throws(() => decodeEdition(header.subarray(0, 6)), { code: 'UNSUPPORTED_CONTENT' })
  const square = Buffer.from(header)
  square.writeUInt32BE(4096, 14)
  square.writeUInt32BE(4096, 18)
  assert.throws(() => decodeEdition(square), { code: 'UNVERIFIED' })
  for (const [offset, value] of [
    [4, 2],
    [22, 16],
    [24, 4],
    [20, 4097],
    [16, 1],
  ]) {
    const invalid = Buffer.from(header)
    invalid.writeUInt16BE(value, offset)
    assert.throws(() => decodeEdition(invalid), {
      code: offset < 14 || offset >= 22 ? 'UNSUPPORTED_CONTENT' : 'UNVERIFIED',
    })
  }
})

test('guide and review layers must be effectively hidden. The PSD order and child flags survive', () => {
  for (const name of [
    '00_GUIDES · block-in',
    '90_REVIEW',
    '02 Sketch | profile',
    '01 · 起稿',
    '辅助线',
    '对照标记',
  ]) {
    assert.throws(() => exportLayers([{ name }]), { code: 'PROTECTED' })
    assert.throws(() => exportLayers([{ name: 'Ink', children: [{ name }] }]), { code: 'PROTECTED' })
    const hidden = { name: 'Draft', hidden: true, children: [{ name, hidden: false }] }
    assert.deepEqual(exportLayers([{ name: 'Base' }, hidden]), [hidden, { name: 'Base', hidden: false }])
  }
})

async function setup() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'atelier-export-'))
  const data = join(dir, 'scratch')
  await mkdir(data)
  const bytes = randomBytes(128)
  const program = {
    kind: 'checkpoint',
    width: 64,
    height: 80,
    layers: 2,
    paths: 1,
    groups: 0,
    source: sha(bytes),
    png: sha('png'),
    composite: sha('pixels', 'sha512'),
    excluded: [],
  }
  const projectId = 'bridge-' + randomUUID(),
    sessionId = randomUUID()
  const original = join(dir, 'source.psd')
  await writeFile(original, bytes)
  await writeFile(join(dir, 'edition.json'), JSON.stringify(program))
  const store = await editionStore(dir, { id: projectId })
  const calls = []
  const bridge = {
    sessionId,
    status: async () => ({ available: true, version: '25.9.0', transport: {} }),
    edition: async (msg, signal, session) => {
      calls.push({ msg, session })
      return { format: msg.format, reopened: true, composite: program.composite }
    },
  }
  const options = { id: projectId, secret: randomBytes(32), store, dir, data }
  const protocol = exportProtocol(options, bridge)
  const args = {
    projectId,
    sessionId,
    revision: program.source,
    format: 'psd',
    action: 'create',
    exportId: randomUUID(),
  }
  const stage = join(data, 'Proof-' + args.exportId + '.psd')
  const folder = join(dir, 'export-' + args.exportId)
  const run = async (extra = {}, signal) =>
    (await protocol.call('ps_export', { ...args, ...extra }, signal)).data
  return { protocol, original, options, bridge, bytes, calls, args, stage, folder, run }
}

test('export exposes two operations and accepts no paths, stale revisions or detached sessions', async () => {
  const { protocol, run, calls, bridge } = await setup()
  assert.deepEqual(
    protocol.tools.map((t) => t.name),
    ['ps_capabilities', 'ps_export']
  )
  const { data } = await protocol.call('ps_capabilities', {})
  assert.equal(data.exportEnabled, true)
  assert.equal(data.writeEnabled, false)
  assert.equal(data.pixels, 'none')
  assert.equal((await protocol.call('ps_apply', {})).data.code, 'UNSUPPORTED_TOOL')
  for (const arg of [{ path: 'a' }, { format: 'psb' }, { action: 'overwrite' }, { exportId: '../bad' }])
    assert.equal((await run(arg)).code, 'INVALID_ARGUMENT')
  for (const arg of [{ sessionId: randomUUID() }, { projectId: 'other' }])
    assert.equal((await run(arg)).code, 'STALE_BINDING')
  assert.equal((await run({ revision: sha('else') })).code, 'STALE_REVISION')
  assert.equal((await run({}, AbortSignal.abort())).code, 'CANCELLED')
  bridge.status = async () => ({ available: false })
  assert.equal((await run()).code, 'UNAVAILABLE')
  assert.equal(calls.length, 0)
})

test('publish exact bytes once, reconcile a finished job in a fresh session without Photoshop', async () => {
  const { options, run, calls, bytes, args, bridge } = await setup()
  const first = await run()
  assert.equal(first.verified, true)
  assert.equal(first.replayed, false)
  assert.equal(first.reopened, true)
  assert.equal(first.sha256, args.revision)
  assert.deepEqual(await readFile(first.path), bytes)
  assert.deepEqual(await readdir(options.data), [])
  assert.equal((await run()).path, first.path)
  assert.equal((await run()).replayed, true)
  assert.equal((await run({ action: 'verify', format: 'png' })).code, 'REQUEST_CONFLICT')
  const sessionId = randomUUID()
  const next = exportProtocol(options, { ...bridge, sessionId, status: async () => ({ available: false }) })
  const lookup = { ...args, action: 'verify' }
  assert.equal((await next.call('ps_export', lookup)).data.code, 'STALE_BINDING')
  assert.equal((await next.call('ps_export', { ...lookup, sessionId })).data.path, first.path)
  assert.deepEqual(calls, [
    { msg: { op: 'edition', format: 'psd', exportId: args.exportId }, session: args.sessionId },
  ])
})

test('tampering with a finished file, binding, signature or source invalidates verification', async () => {
  const { run, original } = await setup()
  const { path } = await run()
  const marker = join(dirname(path), 'complete.json')
  const good = await readFile(marker)
  const record = JSON.parse(good)
  record.body.paths = 41
  await writeFile(marker, JSON.stringify(record))
  assert.equal((await run({ action: 'verify' })).code, 'CHECKPOINT_INVALID')
  await writeFile(marker, good)
  await writeFile(path, 'bad')
  assert.equal((await run()).code, 'CHECKPOINT_INVALID')
  assert.equal(await readFile(path, 'utf8'), 'bad')
  await writeFile(original, 'different')
  assert.equal((await run({ action: 'verify' })).code, 'STALE_BINDING')
})

test('preexisting scratch data is untouched and a reserved but incomplete ID cannot be replayed', async () => {
  const { stage, calls, folder, run } = await setup()
  await writeFile(stage, 'existing')
  assert.equal((await run()).code, 'CHECKPOINT_INVALID')
  assert.equal(await readFile(stage, 'utf8'), 'existing')
  assert.equal((await run()).code, 'CHECKPOINT_INVALID')
  assert.deepEqual(await readdir(folder), [])
  assert.equal(calls.length, 0)
})

test('no publication after failed host proof, changed scratch bytes, changed source or lost binding', async () => {
  for (const [fault, code] of Object.entries({
    reopened: 'UNVERIFIED',
    composite: 'UNVERIFIED',
    format: 'UNVERIFIED',
    stage: 'CHECKPOINT_INVALID',
    source: 'STALE_BINDING',
    session: 'STALE_BINDING',
    abort: 'CANCELLED',
  })) {
    const { bridge, run, stage, original, folder } = await setup()
    const controller = new AbortController()
    const edition = bridge.edition
    bridge.edition = async (...args) => {
      const proof = await edition(...args)
      if (fault in proof) proof[fault] = false
      if (fault === 'stage') await writeFile(stage, 'changed')
      if (fault === 'source') await writeFile(original, 'changed')
      if (fault === 'session') bridge.sessionId = randomUUID()
      if (fault === 'abort') controller.abort()
      return proof
    }
    assert.equal((await run({}, controller.signal)).code, code, fault)
    assert.deepEqual(await readdir(folder), [], fault)
  }
})

test('overlapping creates do not run another host check', async () => {
  const { run, calls } = await setup()
  const first = run()
  assert.equal((await run({ exportId: randomUUID() })).code, 'BUSY')
  assert.equal((await first).verified, true)
  assert.equal(calls.length, 1)
})
