import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { basename, join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { WebSocket } from 'ws'

async function setup(t, extra = []) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  server.close()
  await once(server, 'close')
  const dir = execFileSync(process.execPath, ['scripts/build.mjs', 'link', String(port), ...extra], {
    encoding: 'utf8',
  }).trim()
  await writeFile(join(dir, 'SIMULATION.txt'), 'O: Node VM only. No Photoshop.')
  const manifest = JSON.parse(await readFile(join(dir, 'panel', 'manifest.json')))
  assert.deepEqual(manifest.requiredPermissions, { network: { domains: ['ws://localhost:' + port] } })
  const child = spawn(process.execPath, ['scripts/listen.mjs', basename(dir)], { windowsHide: true })
  t.after(() => {
    if (child.exitCode == null) child.kill()
  })
  const closed = once(child, 'close')
  await Promise.race([
    once(child.stdout, 'data'),
    closed.then(() => {
      throw Error('No listener')
    }),
  ])
  const url = 'ws://127.0.0.1:' + port + '/a0/'
  const pair = JSON.parse(await readFile(join(dir, 'pair.json')))
  return { dir, closed, url, pair }
}

test('a missing panel receipt never counts as success', { timeout: 15000 }, async (t) => {
  const { dir, closed, url, pair } = await setup(t)
  const ws = new WebSocket(url + pair.key)
  const [frame] = await once(ws, 'message')
  ws.send(
    JSON.stringify({ ...JSON.parse(frame), round: 1, version: '25.9.0', documents: 1, state: 'visible' })
  )
  const [reply] = await once(ws, 'message')
  assert.equal(JSON.parse(reply).received, 1)
  ws.close()
  assert.equal((await closed)[0], 1)
  const result = JSON.parse(await readFile(join(dir, 'listener.json')))
  assert.equal(result.result, 'receipt-missing')
  assert.deepEqual(result.events, [])
})

test('websocket constructor errors do not disclose the pairing key', async () => {
  const exchange = runInNewContext((await readFile('probe/exchange.js', 'utf8')) + '\nexchange', {
    WebSocket: class {
      constructor(url) {
        throw Error('Permission denied to the url ' + url)
      }
    },
  })
  await assert.rejects(
    exchange({ port: 43185, key: 'private' }, () => ({}), 1),
    { message: 'permission denied' }
  )
})

for (const onLoad of [false, true])
  test(
    'built panel against real loopback with simulated UXP and hidden panel, onLoad=' + onLoad,
    { timeout: 15000 },
    async (t) => {
      const { dir, closed, url, pair } = await setup(t, onLoad ? ['--on-load'] : [])
      const wrong = new WebSocket(url + '0'.repeat(48))
      await once(wrong, 'error')
      for (const bad of [
        'null',
        '{}',
        'invalid',
        JSON.stringify({ round: 2, documents: 0, state: 'hidden', version: '1.0.0' }),
      ]) {
        const client = new WebSocket(url + pair.key)
        const ended = once(client, 'close')
        await once(client, 'message')
        client.send(bad)
        await ended
      }
      let panel, start
      const status = {}
      const uxp = {
        host: { version: '0.0.0' },
        entrypoints: {
          setup(obj) {
            panel = obj.panels.atelierLink
          },
        },
      }
      const mock = { uxp, photoshop: { app: { documents: [] } } }
      runInNewContext(await readFile(join(dir, 'panel', 'main.js'), 'utf8'), {
        document: {
          getElementById: (id) =>
            id === 'status'
              ? status
              : {
                  addEventListener: (name, fn) => {
                    start = fn
                  },
                },
        },
        require: (name) => mock[name],
        WebSocket,
        clearTimeout,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 5000 ? ms : 20),
      })
      panel.show()
      panel.destroy()
      panel.show()
      const running = onLoad ? null : start()
      panel.hide()
      await running
      assert.equal((await closed)[0], 0)
      assert.match(status.textContent, /第 2 次连接已确认/)
      const result = JSON.parse(await readFile(join(dir, 'listener.json')))
      assert.equal(result.result, 'completed')
      assert.ok(result.events.every((e) => e.acknowledged))
      assert.deepEqual(
        result.events.map((x) => [x.round, x.state]),
        [
          [1, 'hidden'],
          [2, 'hidden'],
        ]
      )
      assert.ok(!JSON.stringify(result).includes(pair.key))
    }
  )
