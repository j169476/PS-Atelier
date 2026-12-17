import { WebSocketServer } from 'ws'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { once } from 'node:events'

const id = process.argv[2]
if (!/^link-[a-f0-9-]{36}$/.test(id)) throw Error('Expected a generated link id')
const dir = resolve('runtime', id)
const pair = JSON.parse(await readFile(resolve(dir, 'pair.json'), 'utf8'))
if (
  id !== pair.id ||
  !/^[a-f0-9]{48}$/.test(pair.key) ||
  !Number.isInteger(pair.port) ||
  pair.port < 1024 ||
  pair.port > 65535
)
  throw Error('Invalid probe')
await writeFile(resolve(dir, 'listener.started'), new Date().toISOString(), { flag: 'wx' })
const server = new WebSocketServer({
  host: '127.0.0.1',
  port: pair.port,
  path: '/a0/' + pair.key,
  maxPayload: 1024,
  perMessageDeflate: false,
})
const events = []
let active,
  done = false
function finish(result) {
  if (done) return
  done = true
  clearTimeout(timer)
  for (const ws of server.clients) ws.terminate()
  server.close()
  console.log(result)
  if (result !== 'completed') process.exitCode = 1
  return writeFile(resolve(dir, 'listener.json'), JSON.stringify({ id, result, events }, null, 2), {
    flag: 'wx',
  })
}
const timer = setTimeout(() => finish('timeout'), 90000)
server.on('connection', (ws) => {
  ws.on('error', () => ws.terminate())
  if (active || done || events.length >= 2) return ws.terminate()
  active = ws
  ws.on('close', () => {
    if (active === ws) active = null
  })
  const challenge = randomBytes(16).toString('hex')
  const start = Date.now()
  ws.once('message', (bytes, binary) => {
    let value
    try {
      value = JSON.parse(bytes.toString())
    } catch {
      return ws.terminate()
    }
    if (
      binary ||
      !value ||
      value.challenge !== challenge ||
      value.round !== events.length + 1 ||
      !Number.isSafeInteger(value.documents) ||
      value.documents < 0 ||
      typeof value.version !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(value.version) ||
      !['script', 'visible', 'hidden'].includes(value.state)
    )
      return ws.terminate()
    const { round, version, documents, state } = value
    const record = {
      round,
      version,
      documents,
      state,
      ms: Date.now() - start,
      time: new Date().toISOString(),
    }
    // UXP can deliver the receipt but leave the WebSocket closing for ~30s.
    // Complete on application acknowledgement, never on a disconnect alone.
    const deadline = setTimeout(() => finish('receipt-timeout'), 5000)
    const lost = () => {
      clearTimeout(deadline)
      finish('receipt-missing')
    }
    ws.once('close', lost)
    ws.once('message', (data, isBinary) => {
      clearTimeout(deadline)
      ws.off('close', lost)
      if (isBinary || data.toString() !== JSON.stringify({ acknowledged: round }))
        return finish('invalid-receipt')
      events.push({ ...record, acknowledged: true })
      console.log(record)
      active = null
      if (round === 2) return finish('completed')
      ws.terminate()
    })
    ws.send(JSON.stringify({ received: round }))
  })
  ws.send(JSON.stringify({ challenge }))
})
await once(server, 'listening')
console.log('Listening on loopback for 90s')
