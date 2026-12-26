import test from 'node:test'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import nacl from 'tweetnacl'
import { makeWire } from '../adapters/wire.mjs'

const src = await readFile('apps/uxp/panel.js', 'utf8')
const config = { id: 'pair', plugin: 'test', port: 43186, target: 'fixed', pixels: 'region' }
const session = 'b2d7bdf3-a10d-482e-b4e0-a4b23d155cc1'
const pixels = {
  op: 'pixels',
  key: session + ':1',
  layer: null,
  version: '1',
  bounds: { left: 1, top: 1, right: 3, bottom: 3 },
}

async function setup(t, mode = 'region', options = {}) {
  const service = nacl.box.keyPair(),
    storage = new Map(),
    sends = [],
    reads = [],
    timers = new Map()
  let socket,
    identity,
    stop,
    modal = 0
  const uxp = {
    host: { version: options.version ?? '25.9.0' },
    entrypoints: {
      setup({ plugin }) {
        plugin.create()
        stop = plugin.destroy
      },
    },
    storage: {
      secureStorage: { getItem: async (k) => storage.get(k), setItem: async (k, v) => storage.set(k, v) },
      localFileSystem: {
        getDataFolder: async () => ({
          createFile: async () => ({
            write: async (json) => {
              identity = JSON.parse(json)
            },
          }),
        }),
      },
    },
  }
  const photoshop = {
    core: {
      executeAsModal: async (fn) => {
        modal++
        if (options.busy) throw Object.assign(Error('busy'), { number: 9 })
        await fn()
      },
    },
  }
  class Socket {
    constructor(url) {
      assert.equal(url, 'ws://localhost:43186/atelier/v1')
      socket = this
      this.readyState = 1
    }
    send(bytes) {
      sends.push(new Uint8Array(bytes))
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }
  const elements = {}
  const secretHex = Buffer.from(service.publicKey).toString('hex')
  runInNewContext(src, {
    photoshopVersions,
    require: (n) => ({ uxp, photoshop })[n],
    document: { getElementById: (key) => (elements[key] ??= {}) },
    setTimeout: (fn, ms) => {
      const h = Symbol()
      timers.set(h, { fn, ms })
      return h
    },
    clearTimeout: (h) => timers.delete(h),
    nacl,
    makeWire,
    WebSocket: Socket,
    Uint8Array,
    atob,
    config: { ...config, server: secretHex },
    readPhotoshop: async (req, write) => {
      reads.push(req)
      if (req.bounds) {
        await write(new Uint8Array([1, 2, 3, 4]))
        return { id: req.id, host: uxp.host.version, frame: { width: 1, height: 1 } }
      }
      return { id: req.id, host: uxp.host.version, docs: [] }
    },
  })
  await tick()
  t.after(() => stop())
  assert.deepEqual(Object.keys(identity).sort(), ['host', 'id', 'panel', 'server'])
  assert.equal(identity.host, uxp.host.version)
  assert.equal(identity.server, secretHex)
  assert.equal(storage.size, 1)
  const wire = makeWire(nacl, service.secretKey, Buffer.from(identity.panel, 'hex'), 'server')
  const receive = () => wire.open(sends.shift())
  async function send(m) {
    socket.onmessage({ data: Buffer.from(wire.seal(m)).toString('base64') })
    await tick()
  }
  socket.onopen()
  const { data: hello } = receive()
  assert.equal(hello.type, 'hello')
  await send({
    type: 'welcome',
    protocol: 1,
    id: config.id,
    pixels: mode,
    echo: options.wrongNonce ? 'old' : hello.nonce,
    session,
    until: Date.now() + 300000,
  })
  if (socket.readyState === 1) assert.equal(receive().data.type, 'ready')
  return {
    reads,
    receive,
    send,
    timers,
    stop,
    socket,
    modal: () => modal,
    request: (args) => send({ type: 'read', requestId: 'req', session, args }),
  }
}
test('panel identifies the 2027 host in its read replies', async (t) => {
  const p = await setup(t, 'region', { version: '28.0.0' })
  await p.request({ op: 'list' })
  assert.equal(p.receive().data.result.host, '28.0.0')
})
test('panel rejects unmatched handshake and policy upgrade and backs off without reading', async (t) => {
  for (const [mode, opts] of [
    ['full', {}],
    ['none', { wrongNonce: true }],
  ]) {
    const p = await setup(t, mode, opts)
    assert.equal(p.socket.readyState, 3)
    assert.equal(p.reads.length, 0)
    assert.equal(p.timers.size, 1)
    const retry = [...p.timers.values()][0]
    assert.ok(retry.ms >= 250 && retry.ms < 450)
    p.stop()
    assert.equal(p.timers.size, 0)
  }
})
test('panel rejects unknown ops, substituted paths, excess regions and disabled pixels before modal entry', async (t) => {
  for (const [policy, args] of [
    ['region', { op: 'write' }],
    ['region', { op: 'list', target: 'elsewhere' }],
    ['none', pixels],
    ['region', { ...pixels, bounds: { ...pixels.bounds, right: 1025 } }],
    ['region', { ...pixels, bounds: { ...pixels.bounds, right: 512, bottom: 512 } }],
    ['region', { ...pixels, script: 'extra' }],
  ]) {
    const p = await setup(t, policy)
    await p.request(args)
    assert.equal(p.reads.length, 0)
    assert.equal(p.modal(), 0)
    assert.equal(p.socket.readyState, 3)
  }
})
test('a read-only panel rejects a direct paint message, even from its pinned server', async (t) => {
  const p = await setup(t)
  await p.send({ type: 'paint', requestId: 'req', session, args: { op: 'paint', operations: [] } })
  assert.equal(p.socket.readyState, 3)
  assert.equal(p.modal(), 0)
  assert.equal(p.reads.length, 0)
})
test('panel confines reads to local target, scopes modal entry and reports contention once', async (t) => {
  const p = await setup(t)
  await p.request({ op: 'list' })
  assert.equal(p.receive().data.result.docs.length, 0)
  assert.equal(p.modal(), 0)
  assert.equal(p.reads[0].target, config.target)
  await p.request(pixels)
  assert.equal(p.modal(), 1)
  assert.deepEqual([...p.receive().bytes], [1, 2, 3, 4])
  const blocked = await setup(t, 'region', { busy: true })
  await blocked.request(pixels)
  assert.equal(blocked.receive().data.result.error, 'BUSY')
  assert.equal(blocked.modal(), 1)
  assert.equal(blocked.reads.length, 0)
})
