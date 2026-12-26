import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'
import nacl from 'tweetnacl'
import { makeWire } from './wire.mjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { pluginId } from './identity.mjs'
import { ensure, ReadError } from '../core/contracts.mjs'

const defaults = {
  heartbeat: 3000,
  silence: 12000,
  handshake: 5000,
  lease: 600000,
  read: 10000,
  write: 30000,
}
const valid = (ok) => ensure(ok, 'UNVERIFIED')
const exact = (m, keys) => m && typeof m === 'object' && Object.keys(m).sort().join(',') === keys

export async function createBridge(options, timing = {}) {
  const { id, secret, peer, port, store, pixels, work, paint } = options
  valid(!paint || work?.paint)
  valid(!options.project || (!work && !paint && !options.retouch && !options.edition))
  valid(!options.retouch || (!work && !paint))
  valid(!options.edition || (!options.retouch && !work && !paint))
  const compileOutline =
    paint && options.pathFill && options.outlines ? (await import('./outline.mjs')).compileOutline : undefined
  const time = { ...defaults, ...timing }
  // Fail initialization on a corrupt public pin, before accepting any sockets.
  valid(nacl.scalarMult(secret, peer).some((b) => b !== 0))
  const http = createServer((_, res) => res.writeHead(404).end())
  http.maxConnections = 8
  http.headersTimeout = 5000
  const server = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4456492 })
  const stats = { connections: 0, pongs: 0, requests: 0, rejected: 0 }
  let current,
    busy = false,
    closed = false,
    generation = randomUUID()
  http.on('upgrade', (req, socket, head) => {
    const { origin, host } = req.headers
    if (
      closed ||
      socket.remoteAddress !== '127.0.0.1' ||
      req.url !== '/atelier/v1' ||
      host !== 'localhost:' + http.address().port ||
      (origin !== undefined && !['null', 'file://', 'uxp://' + pluginId].includes(origin))
    ) {
      stats.rejected++
      socket.destroy()
      return
    }
    server.handleUpgrade(req, socket, head, (ws) => server.emit('connection', ws))
  })
  function drop(client, code = 'UNAVAILABLE') {
    if (client.done) return
    client.done = true
    clearTimeout(client.deadline)
    clearInterval(client.pulse)
    if (current === client) {
      current = null
      generation = randomUUID()
    }
    if (client.pending) client.pending.finish(new ReadError(code))
    client.ws.terminate()
  }
  function expired(c) {
    return Date.now() >= c.until || Date.now() - c.last > time.silence
  }
  function active() {
    if (current && expired(current)) drop(current)
    return current
  }
  function pulse(c) {
    if (expired(c)) return drop(c)
    if (c.awaiting) return
    c.awaiting = true
    try {
      c.send({ type: 'ping', session: c.session, tick: ++c.tick })
    } catch {
      drop(c)
    }
  }
  function accept(c, m, bytes) {
    valid(m && !c.done)
    if (c.stage === 'hello') {
      valid(
        !bytes.length &&
          exact(
            m,
            options.project
              ? 'host,id,nonce,plugin,project,protocol,type'
              : options.edition
                ? 'edition,host,id,nonce,plugin,protocol,type'
                : options.retouch
                  ? 'host,id,nonce,plugin,protocol,retouch,type'
                  : m.paint === true && m.documents === true && m.jobs === 2
                    ? 'documents,host,id,jobs,nonce,paint,plugin,protocol,type'
                    : m.paint === true && m.documents === true
                      ? 'documents,host,id,nonce,paint,plugin,protocol,type'
                      : m.documents === true
                        ? 'documents,host,id,nonce,plugin,protocol,type'
                        : 'host,id,nonce,plugin,protocol,type'
          ) &&
          (!options.project || m.project === 1) &&
          (!options.edition || m.edition === 1) &&
          (!options.retouch || m.retouch === 1) &&
          (!work || m.documents === true) &&
          (!paint || (m.paint === true && m.jobs === 2)) &&
          m.type === 'hello' &&
          m.protocol === 1 &&
          m.plugin === pluginId &&
          m.id === id &&
          photoshopVersions.includes(m.host) &&
          (options.hostVersion === undefined || m.host === options.hostVersion) &&
          /^[0-9a-f]{48}$/.test(m.nonce)
      )
      valid(!active())
      c.version = m.host
      c.stage = 'verify'
      c.until = Date.now() + time.lease
      c.send({
        type: 'welcome',
        protocol: 1,
        id,
        session: c.session,
        echo: m.nonce,
        until: c.until,
        pixels,
        ...(options.project ? { project: 1 } : {}),
        ...(options.edition ? { edition: 1 } : {}),
        ...(options.retouch ? { retouch: 1 } : {}),
        ...(work ? { documents: true } : {}),
        ...(paint ? { paint: true, jobs: 2 } : {}),
      })
      return
    }
    valid(m.session === c.session && Date.now() < c.until)
    if (c.stage === 'verify') {
      valid(!active() && !bytes.length && exact(m, 'session,type') && m.type === 'ready')
      c.stage = 'paired'
      clearTimeout(c.deadline)
      c.deadline = setTimeout(() => drop(c), time.lease)
      c.last = Date.now()
      current = c
      generation = c.session
      stats.connections++
      c.pulse = setInterval(() => pulse(c), time.heartbeat)
      pulse(c)
      return
    }
    valid(active() === c)
    if (m.type === 'pong') {
      valid(exact(m, 'session,tick,type') && !bytes.length && c.awaiting && m.tick === c.tick)
      c.last = Date.now()
      c.awaiting = false
      stats.pongs++
      return
    }
    valid(exact(m, 'result,session,type') && m.type === 'result' && c.pending)
    const result = m.result
    valid(result.id === c.pending.id && result.host === c.version)
    if (result.error) {
      valid(
        !bytes.length &&
          ([
            'STALE_BINDING',
            'STALE_REVISION',
            'INVALID_LAYER',
            'UNVERIFIED',
            'BUSY',
            'PROTECTED',
            'UNSUPPORTED_CONTENT',
          ].includes(result.error) ||
            (['assets', 'paint'].includes(c.pending.op) &&
              ['BRUSH_STATE', 'BRUSH_MISSING', 'BRUSH_AMBIGUOUS', 'STALE_ASSET'].includes(result.error)) ||
            (['paint', 'reconcile', 'checkpoint'].includes(c.pending.op) &&
              [
                'PLAN_EXPIRED',
                'INACTIVE',
                'UNKNOWN',
                'ACCESS_DENIED',
                'CANCELLED',
                'CHECKPOINT_FAILED',
              ].includes(result.error)) ||
            (c.pending.op === 'document' &&
              ['WORK_EXISTS', 'ACCESS_DENIED', 'UNKNOWN'].includes(result.error)))
      )
      const error = new ReadError(result.error)
      if (c.pending.op === 'paint' && error.code === 'CANCELLED') error.notStarted = true
      c.pending.finish(error)
      return
    }
    if (c.pending.op === 'project') {
      valid(
        options.project &&
          !bytes.length &&
          exact(result, 'host,id,proof') &&
          exact(result.proof, 'phase,reopened,undo,unit')
      )
      c.pending.finish(null, result.proof)
    } else if (c.pending.op === 'edition') {
      valid(
        options.edition &&
          !bytes.length &&
          exact(result, 'host,id,proof') &&
          exact(result.proof, 'composite,format,reopened')
      )
      c.pending.finish(null, result.proof)
    } else if (c.pending.op === 'retouch') {
      valid(
        options.retouch &&
          !bytes.length &&
          exact(result, 'host,id,proof') &&
          exact(result.proof, 'after,requestId,stage')
      )
      c.pending.finish(null, result.proof)
    } else if (c.pending.op === 'assets') {
      valid(!bytes.length && exact(result, 'assets,host,id'))
      c.pending.finish(null, result.assets)
    } else if (c.pending.op === 'checkpoint') {
      valid(
        !bytes.length && exact(result, 'host,id,proof') && exact(result.proof, 'checkpointId,composite,phase')
      )
      c.pending.finish(null, result.proof)
    } else if (['paint', 'reconcile'].includes(c.pending.op)) {
      valid(exact(result, 'host,id,proof') && !bytes.length && Array.isArray(result.proof?.docs))
      c.pending.finish(null, result.proof)
    } else if (c.pending.op === 'pixels') {
      valid(exact(result, 'frame,host,id') && result.frame && !('bytes' in result.frame))
      valid(
        bytes.length <= c.pending.limit && (result.frame.empty === true ? !bytes.length : bytes.length > 0)
      )
      c.pending.finish(null, { ...result.frame, bytes })
    } else {
      valid(exact(result, 'docs,host,id') && Array.isArray(result.docs) && !bytes.length)
      c.pending.finish(null, result.docs)
    }
  }
  server.on('connection', (ws) => {
    const wire = makeWire(nacl, secret, peer, 'server')
    const c = {
      ws,
      session: randomUUID(),
      stage: 'hello',
      tick: 0,
      send(message) {
        ws.send(Buffer.from(wire.seal(message)).toString('base64'))
      },
    }
    c.deadline = setTimeout(() => drop(c), time.handshake)
    ws.on('error', () => drop(c))
    ws.on('close', () => drop(c))
    ws.on('message', (body, binary) => {
      try {
        valid(binary && body.length <= (c.stage === 'paired' ? (c.pending?.limit ?? 0) + 262188 : 2048))
        const { data, bytes } = wire.open(body)
        accept(c, data, bytes)
      } catch {
        stats.rejected++
        drop(c, 'UNVERIFIED')
      }
    })
  })
  try {
    http.listen({ host: '127.0.0.1', port, exclusive: true })
    await once(http, 'listening')
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e
    busy = true
  }
  async function request(args, signal, expectedSession) {
    const c = active()
    if (expectedSession) ensure(c?.session === expectedSession, 'STALE_BINDING')
    ensure(c, busy ? 'BUSY' : 'UNAVAILABLE')
    ensure(!c.pending, 'BUSY')
    await store.readBaseline()
    ensure(c === active(), 'STALE_BINDING')
    if (signal?.aborted) throw Object.assign(new ReadError('CANCELLED'), { notStarted: true })
    ensure(!c.pending, 'BUSY')
    const b = args.bounds
    const limit = b ? (b.right - b.left) * (b.bottom - b.top) * 4 : 0
    return new Promise((resolve, reject) => {
      const requestId = randomUUID()
      const cancel = () => {
        if (args.op !== 'paint') return drop(c, 'CANCELLED')
        // Keep waiting for the verified outcome. An abort can race a native commit.
        try {
          c.send({ type: 'cancel', session: c.session, requestId })
        } catch {
          drop(c)
        }
      }
      const timer = setTimeout(
        () => drop(c),
        ['document', 'paint', 'reconcile', 'checkpoint', 'retouch', 'edition', 'project'].includes(args.op)
          ? time.write
          : time.read
      )
      c.pending = {
        id: requestId,
        op: args.op,
        limit,
        finish(error, result) {
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          c.pending = null
          if (error) reject(error)
          else resolve(result)
        },
      }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        stats.requests++
        c.send({
          type: ['document', 'paint', 'reconcile', 'checkpoint', 'retouch', 'edition', 'project'].includes(
            args.op
          )
            ? args.op
            : 'read',
          session: c.session,
          requestId,
          args,
        })
      } catch {
        drop(c)
      }
    })
  }
  return {
    projectId: store.projectId,
    ...(options.project ? { project: (args, signal, session) => request(args, signal, session) } : {}),
    ...(options.edition ? { edition: (args, signal, session) => request(args, signal, session) } : {}),
    ...(options.retouch ? { retouch: (args, signal, session) => request(args, signal, session) } : {}),
    backend: 'panel',
    evidence: 'A0-manual / Photoshop / UXP panel v1',
    get sessionId() {
      active()
      return generation
    },
    get port() {
      return http.address()?.port
    },
    get stats() {
      return { ...stats }
    },
    async status() {
      const available = Boolean(active())
      return {
        available,
        version: current?.version ?? null,
        reason: available ? undefined : busy ? 'BUSY' : 'UNAVAILABLE',
        transport: {
          protocol: 1,
          state: available ? 'paired' : busy ? 'busy' : closed ? 'closed' : 'offline',
          writeEnabled: Boolean(work && available && !work.frozen),
          ...(work ? { frozen: work.frozen } : {}),
          ...(paint ? { unresolved: work.unresolved } : {}),
        },
      }
    },
    ...(work
      ? {
          document: (args, signal) =>
            work.execute(args, (msg, session) => request(msg, signal, session), signal),
        }
      : {}),
    ...(paint
      ? {
          pathFill: options.pathFill === true,
          compileOutline,
          ...(options.brushes && options.pathFill
            ? { assets: (sessionId, signal) => request({ op: 'assets' }, signal, sessionId) }
            : {}),
          comparison: work.comparison,
          checkpoint: (args, signal) =>
            work.checkpoint(args, (msg, session) => request(msg, signal, session), signal),
          job: (args, signal, validate) =>
            work.job(args, (msg, session) => request(msg, signal, session), signal, validate),
          paint: (args, signal, validate) =>
            work.paint(args, (msg, session) => request(msg, signal, session), signal, validate),
        }
      : {}),
    async list(signal) {
      const docs = await request({ op: 'list' }, signal)
      if (work) return work.checkDocs(docs)
      valid(!docs.some((d) => d.work))
      return docs
    },
    async read(doc, layer, bounds, signal) {
      ensure(pixels !== 'none', 'PIXELS_DISABLED')
      if (doc.work) await work.verify(doc.work.key)
      ensure(doc.key.startsWith(generation + ':'), 'STALE_BINDING')
      return request(
        { op: 'pixels', key: doc.key, version: doc.version, layer: layer?.key ?? null, bounds },
        signal
      )
    },
    async close() {
      if (closed) return
      closed = true
      if (current) drop(current)
      for (const socket of server.clients) socket.terminate()
      server.close()
      if (http.listening) {
        const done = once(http, 'close')
        http.close()
        http.closeAllConnections()
        await done
      }
    },
  }
}
