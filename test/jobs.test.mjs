import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import nacl from 'tweetnacl'

const code = await readFile('apps/uxp/jobs.js', 'utf8')
const host = { version: '25.9.0' }
const make = runInNewContext(code + '\njobStorage', {
  require: () => ({ host }),
  nacl,
  Uint8Array,
  hex: (bytes) => Buffer.from(bytes).toString('hex'),
  unhex: (s) => new Uint8Array(Buffer.from(s, 'hex')),
  readPhotoshop: async (req, receive) => {
    await receive(new Uint8Array([req.value]))
    return { frame: { width: 1024, height: 1024 } }
  },
})
function fixture() {
  const files = new Map(),
    secret = nacl.randomBytes(32)
  const config = { id: randomUUID(), data: 'fixed' }
  const folder = {
    nativePath: 'fixed',
    async createFile(name, { overwrite }) {
      assert.equal(overwrite, false)
      if (files.has(name)) throw Error('duplicate')
      const entry = {
        name,
        isFile: true,
        async read() {
          return files.get(name).raw
        },
        async write(raw) {
          files.set(name, { ...entry, raw })
        },
      }
      return entry
    },
    async getEntry(name) {
      return files.get(name)
    },
  }
  const open = (key = secret) => make(config, folder, key)
  const args = { ticket: 'c'.repeat(64), workKey: randomUUID(), requestId: randomUUID() }
  return { open, files, args }
}
test('panel job receipts cannot cross Photoshop versions', async () => {
  const { open, args } = fixture()
  const record = await open().reserve(args)
  await record.finish({ proof: { outcome: 'committed' } })
  host.version = '28.0.0'
  try {
    await assert.rejects(open().load(args), /UNKNOWN/)
    const second = fixture()
    const next = await second.open().reserve(second.args)
    await next.finish({ proof: { outcome: 'committed' } })
    assert.equal((await second.open().load(second.args)).host, '28.0.0')
  } finally {
    host.version = '25.9.0'
  }
})
test('only a complete, authenticated panel receipt for the intended request can be recovered', async () => {
  const { open, files, args } = fixture()
  const store = open()
  await assert.rejects(store.reserve({ ...args, requestId: '../test' }))
  const record = await store.reserve(args)
  const [entry] = files.values()
  assert.equal(entry.raw, 'reserved')
  await assert.rejects(store.reserve(args))
  await assert.rejects(store.load(args))
  await record.start()
  await assert.rejects(open().load(args))
  await record.finish({ proof: { outcome: 'committed' } })
  assert.equal((await open().load(args)).proof.outcome, 'committed')
  await assert.rejects(open(nacl.randomBytes(32)).load(args))
  await assert.rejects(open().load({ ...args, workKey: randomUUID() }))
  await assert.rejects(open().load({ ...args, ticket: 'a'.repeat(64) }))
  const [saved] = files.values()
  const raw = saved.raw
  assert.doesNotMatch(raw, /committed|outcome/)
  for (const broken of [raw.slice(0, 90), 'zz', raw.slice(0, -1) + (raw.endsWith('0') ? '1' : '0')]) {
    saved.raw = broken
    await assert.rejects(open().load(args))
  }
})
test('fingerprint ignores only the session prefix and checks the entire image and document structure', async () => {
  const store = fixture().open()
  const stamp = (instance, value = 4, name = '颜色') =>
    store.fingerprint({ instance, value }, { id: 2 }, [{ key: instance + ':2', name }])
  const first = await stamp('session1')
  assert.equal(first, await stamp('session2'))
  assert.notEqual(first, await stamp('session2', 5))
  assert.notEqual(first, await stamp('session2', 4, '其他'))
})
