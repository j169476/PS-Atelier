import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { WebSocket } from 'ws'
import nacl from 'tweetnacl'
import { makeWire } from '../adapters/wire.mjs'
import { createBridge } from '../adapters/bridge.mjs'
import { pluginId } from '../adapters/identity.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'

async function until(check, ms = 2000) {
  const limit = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > limit) throw Error('Condition timed out')
    await pause(10)
  }
}
async function setup(t, timing = {}, work, hostVersion) {
  const panel = nacl.box.keyPair()
  const server = nacl.box.keyPair()
  const options = {
    id: randomUUID(),
    ...(work ? { work, paint: true } : {}),
    pixels: 'region',
    port: 0,
    secret: server.secretKey,
    peer: panel.publicKey,
    hostVersion,
    store: { projectId: 'sample', readBaseline: async () => {} },
  }
  const host = await createBridge(options, { heartbeat: 50, silence: 450, handshake: 500, ...timing })
  t.after(() => host.close())
  const call = createReader({ host, encode: (b) => b, pixels: 'region' })
  const url = 'ws://localhost:' + host.port + '/atelier/v1'
  const doc = mockReader().docs[0]
  async function connect({
    key = panel.secretKey,
    hello = {},
    silent = false,
    reply = true,
    echo = true,
    resultVersion = hello.host ?? '25.9.0',
  } = {}) {
    const wire = makeWire(nacl, key, server.publicKey, 'panel')
    const socket = new WebSocket(url, { family: 4 })
    const closed = once(socket, 'close')
    const messages = []
    const send = (data, payload) => socket.send(wire.seal(data, payload))
    const nonce = Buffer.from(nacl.randomBytes(24)).toString('hex')
    let session
    socket.on('message', (body) => {
      const { data: m } = wire.open(Buffer.from(body.toString(), 'base64'))
      if (m.type === 'welcome') {
        assert.equal(m.echo, nonce)
        session = m.session
        send({ type: 'ready', session: echo ? session : randomUUID() })
      }
      if (m.type === 'ping' && !silent) send({ type: 'pong', session, tick: m.tick })
      if (['paint', 'cancel', 'reconcile'].includes(m.type)) messages.push(m)
      if (m.type === 'read') {
        messages.push(m)
        if (reply) {
          const result = { id: m.requestId, host: resultVersion, docs: [{ ...doc, key: session + ':1' }] }
          send({ type: 'result', session, result })
        }
      }
    })
    await once(socket, 'open')
    send({ type: 'hello', protocol: 1, nonce, id: options.id, host: '25.9.0', plugin: pluginId, ...hello })
    return { socket, closed, messages, send }
  }
  return { host, connect, options, call, url }
}
test('2027 accepts a matching panel only and rejects a 2024 reply on the same connection', async (t) => {
  const { host, connect, call } = await setup(t, {}, undefined, '28.0.0')
  const wrong = await connect()
  await wrong.closed
  assert.equal((await host.status()).version, null)
  const hello = { host: '28.0.0' }
  const first = await connect({ hello })
  await until(() => host.stats.connections === 1)
  assert.equal((await call('ps_capabilities', {})).data.hostVersion, '28.0.0')
  assert.equal((await host.list()).length, 1)
  first.socket.close()
  await first.closed
  await until(async () => !(await host.status()).available)
  const other = await connect({ hello, resultVersion: '25.9.0' })
  await until(() => host.stats.connections === 2)
  await assert.rejects(host.list(), { code: 'UNVERIFIED' })
  await other.closed
  assert.equal((await host.status()).version, null)
})
test('authenticated frames reject reflection, tampering, reordering, replay and wrong keys', () => {
  const a = nacl.box.keyPair(),
    b = nacl.box.keyPair()
  const client = makeWire(nacl, a.secretKey, b.publicKey, 'panel')
  const server = makeWire(nacl, b.secretKey, a.publicKey, 'server')
  const bytes = new Uint8Array([0, 1, 254, 255])
  const data = { message: '红色 🎨' }
  const first = client.seal(data, bytes)
  const second = client.seal({})
  const bad = first.slice()
  bad[bad.length - 1] ^= 1
  assert.throws(() => server.open(bad))
  assert.throws(() => server.open(second))
  assert.throws(() => client.open(first))
  assert.throws(() => makeWire(nacl, nacl.box.keyPair().secretKey, a.publicKey, 'server').open(first))
  assert.deepEqual(server.open(first), { data, bytes })
  assert.throws(() => server.open(first))
  assert.deepEqual(server.open(second).data, {})
})
test(
  'unpaired, wrong identity, invalid version, bad challenge and external origin stay offline',
  { timeout: 8000 },
  async (t) => {
    const { host, connect, call, url } = await setup(t)
    assert.equal((await call('ps_inspect', {})).data.code, 'UNAVAILABLE')
    for (const attempt of [
      { key: nacl.box.keyPair().secretKey },
      { hello: { protocol: 2 } },
      { hello: { plugin: 'wrong' } },
      { hello: { host: '26.0.0' } },
      { hello: { id: randomUUID() } },
      { echo: false },
    ]) {
      const client = await connect(attempt)
      await client.closed
      assert.equal((await host.status()).available, false)
    }
    const outsider = new WebSocket(url, { family: 4, origin: 'https://example.invalid' })
    await once(outsider, 'error')
    assert.equal(host.stats.connections, 0)
    assert.equal((await call('ps_capabilities', {})).data.writeEnabled, false)
  }
)
test(
  'only one local owner and one authenticated session survive. Closing releases the port',
  { timeout: 6000 },
  async (t) => {
    const { host, options, connect, call } = await setup(t)
    const args = { ...options, port: host.port }
    const other = await createBridge(args)
    t.after(() => other.close())
    assert.equal((await other.status()).reason, 'BUSY')
    await assert.rejects(other.list(), { code: 'BUSY' })
    const first = await connect()
    await until(() => host.stats.pongs >= 1)
    const session = host.sessionId
    const second = await connect()
    await second.closed
    assert.equal(host.sessionId, session)
    assert.equal((await call('ps_inspect', {})).data.status, 'ok')
    await host.close()
    await first.closed
    const next = await createBridge(args)
    t.after(() => next.close())
    assert.equal(next.port, args.port)
    assert.equal((await next.status()).available, false)
  }
)
test(
  'expired peers lose bindings and reconnecting never replays a lost request',
  { timeout: 6000 },
  async (t) => {
    const { host, connect, call } = await setup(t, { lease: 420 })
    const first = await connect()
    await until(() => host.stats.pongs > 0)
    const {
      data: { projectId, sessionId, documents },
    } = await call('ps_inspect', {})
    const { documentRef } = documents[0]
    await first.closed
    assert.equal((await host.status()).available, false)
    const second = await connect({ reply: false })
    await until(() => host.stats.connections === 2)
    assert.equal((await call('ps_inspect', { projectId, sessionId, documentRef })).data.code, 'STALE_BINDING')
    const pending = call('ps_inspect', {})
    await until(() => second.messages.length === 1)
    second.socket.terminate()
    assert.equal((await pending).data.code, 'UNAVAILABLE')
    const third = await connect()
    await until(() => host.stats.connections === 3)
    await pause(60)
    assert.equal(third.messages.length, 0)
    assert.equal(host.stats.requests, 2)
  }
)
test('heartbeat silence, read timeout and abort close their own sessions', { timeout: 7000 }, async (t) => {
  const { host, connect, call } = await setup(t, { silence: 250, read: 160 })
  const silent = await connect({ silent: true })
  await silent.closed
  assert.equal((await host.status()).available, false)
  for (const cancel of [false, true]) {
    const c = await connect({ reply: false })
    await until(() => host.stats.connections >= (cancel ? 3 : 2))
    const controller = new AbortController()
    const pending = call('ps_inspect', {}, controller.signal)
    await until(() => c.messages.length > 0)
    if (cancel) controller.abort()
    const response = await pending
    assert.equal(response.data.code, cancel ? 'CANCELLED' : 'UNAVAILABLE')
    await c.closed
    assert.equal((await host.status()).available, false)
  }
})
const jobsHello = { documents: true, paint: true, jobs: 2 }
const workForBridge = {
  paint: (args, invoke) => invoke({ op: 'paint', requestId: args.requestId }, args.sessionId),
  job: (args, invoke) => invoke({ op: 'reconcile', requestId: args.requestId }, args.sessionId),
}
test('paint needs receipt support and abort only cancels its scoped message, allowing verified results', async (t) => {
  const { host, connect } = await setup(t, {}, workForBridge)
  const legacy = await connect({ hello: { documents: true, paint: true } })
  await legacy.closed
  assert.equal((await host.status()).available, false)
  const { messages, send } = await connect({ hello: jobsHello })
  await until(() => host.stats.connections === 1)
  const signal = new AbortController()
  const sessionId = host.sessionId,
    requestId = randomUUID()
  const writing = host.paint({ requestId, sessionId }, signal.signal)
  await until(() => messages.length === 1)
  signal.abort()
  await until(() => messages.length === 2)
  const [paint, cancel] = messages
  assert.equal(paint.args.requestId, requestId)
  assert.notEqual(paint.requestId, requestId)
  assert.deepEqual(cancel, { type: 'cancel', session: sessionId, requestId: paint.requestId })
  send({
    type: 'result',
    session: sessionId,
    result: { host: '25.9.0', id: paint.requestId, proof: { outcome: 'rolledBack', docs: [] } },
  })
  assert.equal((await writing).outcome, 'rolledBack')
  assert.equal(host.sessionId, sessionId)
})
test('write timeout invalidates the connection without sending another paint upon reconnect', async (t) => {
  const { host, connect } = await setup(t, { write: 80 }, workForBridge)
  const first = await connect({ hello: jobsHello })
  await until(() => host.stats.connections === 1)
  const sessionId = host.sessionId,
    requestId = randomUUID()
  await assert.rejects(host.paint({ requestId, sessionId }), { code: 'UNAVAILABLE' })
  await first.closed
  assert.equal(first.messages.length, 1)
  const second = await connect({ hello: jobsHello })
  await until(() => host.stats.connections === 2)
  assert.notEqual(host.sessionId, sessionId)
  const request = host.job({ requestId, sessionId: host.sessionId })
  await until(() => second.messages.length === 1)
  const [m] = second.messages
  assert.equal(m.type, 'reconcile')
  assert.equal(m.args.requestId, requestId)
  second.send({
    type: 'result',
    session: m.session,
    result: { id: m.requestId, host: '25.9.0', proof: { docs: [] } },
  })
  await request
  assert.equal(host.stats.requests, 2)
})
