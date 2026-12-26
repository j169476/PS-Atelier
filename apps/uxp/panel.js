// A document controller is bundled only for locally enabled workspaces.
const uxp = require('uxp')
const state = document.getElementById('state')
const detail = document.getElementById('detail')
const setStatus = (text) => {
  state.textContent = text
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const unhex = (s) => Uint8Array.from(s.match(/../g), (pair) => parseInt(pair, 16))
const requirePanel = (ok) => {
  if (!ok) throw Error('Invalid request')
}
const lifespan = 600000
let workspaceController
// A reconnect must wait for any old modal call to finish unwinding.
let stop = false,
  busy = false,
  socket,
  retryTimer,
  failures = 0
function shutdown() {
  stop = true
  clearTimeout(retryTimer)
  if (socket) socket.close()
}
uxp.entrypoints.setup({
  plugin: { create() {}, destroy: shutdown },
  panels: { atelierReader: { show() {}, hide() {} } },
})
async function setup() {
  const host = uxp.host.version
  requirePanel(photoshopVersions.includes(host))
  if (config.dataByHost) config.data = config.dataByHost[host]
  const { secureStorage, localFileSystem } = uxp.storage
  const label = 'reader-' + config.id
  let secret
  try {
    secret = await secureStorage.getItem(label)
  } catch {}
  if (!secret || !secret.length) {
    await secureStorage.setItem(label, nacl.randomBytes(32))
    secret = await secureStorage.getItem(label)
  }
  requirePanel(secret.length === 32 && secret.some((b) => b !== 0))
  const pub = hex(nacl.box.keyPair.fromSecretKey(secret).publicKey)
  const folder = await localFileSystem.getDataFolder()
  if (config.documents || config.project || config.retouch || config.edition)
    requirePanel(config.data && String(folder.nativePath).replace(/\\/g, '/') === config.data)
  const file = await folder.createFile('identity.json', { overwrite: true })
  await file.write(JSON.stringify({ id: config.id, server: config.server, panel: pub, host }))
  if (config.project) workspaceController = { project: studioController(config, folder) }
  if (config.edition) workspaceController = { edition: exportController(config, folder) }
  if (config.retouch) workspaceController = { retouch: retouchController(config, folder, secret) }
  if (config.documents)
    workspaceController = createDocuments(config, config.paint ? jobStorage(config, folder, secret) : null)
  connect(secret)
}
function connect(secret) {
  if (stop) return
  const wire = makeWire(nacl, secret, unhex(config.server), 'panel')
  const nonce = hex(nacl.randomBytes(24))
  let failed = false,
    session,
    until,
    policy,
    documents,
    paint,
    activePaint,
    watch
  let ws
  function close() {
    if (failed) return
    failed = true
    clearTimeout(watch)
    if (ws && ws.readyState < 2) ws.close()
    if (stop) return
    const delay = Math.min(5000, 250 * 2 ** Math.min(5, failures++)) + Math.floor(Math.random() * 200)
    setStatus('等待本机 MCP')
    detail.textContent = '自动重连 · 已丢弃旧请求'
    retryTimer = setTimeout(() => connect(secret), delay)
  }
  function deadline(ms) {
    clearTimeout(watch)
    watch = setTimeout(close, ms)
  }
  function send(data, bytes) {
    requirePanel(!failed && !stop && ws.readyState === 1)
    ws.send(wire.seal(data, bytes).buffer)
  }
  async function handle(event) {
    requirePanel(!failed && !stop && typeof event.data === 'string' && event.data.length < 16384)
    const s = atob(event.data)
    const { data: m, bytes } = wire.open(Uint8Array.from(s, (c) => c.charCodeAt(0)))
    requirePanel(bytes.length === 0)
    if (!session) {
      const ranks = ['none', 'region', 'full']
      requirePanel(m.type === 'welcome' && m.protocol === 1 && m.echo === nonce && m.id === config.id)
      requirePanel(ranks.includes(m.pixels) && ranks.indexOf(m.pixels) <= ranks.indexOf(config.pixels))
      requirePanel(m.documents === undefined || (m.documents === true && config.documents === true))
      requirePanel((config.project ? 1 : undefined) === m.project)
      requirePanel((config.edition ? 1 : undefined) === m.edition)
      requirePanel((config.retouch ? 1 : undefined) === m.retouch)
      documents = m.documents === true
      requirePanel(
        m.paint === undefined || (m.paint === true && m.jobs === 2 && config.paint === true && documents)
      )
      paint = m.paint === true
      requirePanel(typeof m.session === 'string' && m.session.length === 36 && Number.isSafeInteger(m.until))
      requirePanel(m.until > Date.now() && m.until <= Date.now() + lifespan + 1000)
      session = m.session
      policy = m.pixels
      until = m.until
      send({ type: 'ready', session })
      deadline(15000)
      return
    }
    requirePanel(m.session === session && Date.now() < until)
    deadline(Math.min(15000, until - Date.now()))
    if (m.type === 'ping') {
      requirePanel(Number.isSafeInteger(m.tick) && Object.keys(m).sort().join(',') === 'session,tick,type')
      send({ type: 'pong', session, tick: m.tick })
      failures = 0
      setStatus(
        config.project
          ? '已配对 · 分层工程'
          : config.edition
            ? '已配对 · 导出复核'
            : config.retouch
              ? '已配对 · 局部修改'
              : paint
                ? '已配对 · 限定绘制'
                : documents
                  ? '已配对 · 隔离工作文档'
                  : '已配对 · 只读'
      )
      detail.textContent =
        policy === 'none' ? '仅元数据' : policy === 'region' ? '仅局部预览' : '允许全图预览'
      return
    }
    if (config.retouch || config.edition || config.project) {
      const mode = config.project ? 'project' : config.edition ? 'edition' : 'retouch'
      requirePanel(
        m.type === mode &&
          !busy &&
          typeof m.requestId === 'string' &&
          Object.keys(m).sort().join(',') === 'args,requestId,session,type'
      )
      busy = true
      try {
        const result = await workspaceController[mode](
          m.requestId,
          m.args,
          () => !stop && !failed && Date.now() < until
        )
        if (config.retouch?.disconnect && result.proof?.stage === 1) return close()
        send({ type: 'result', session, result })
      } finally {
        busy = false
      }
      return
    }
    if (m.type === 'cancel') {
      requirePanel(
        paint &&
          typeof m.requestId === 'string' &&
          Object.keys(m).sort().join(',') === 'requestId,session,type'
      )
      if (activePaint?.id === m.requestId) activePaint.cancelled = true
      return
    }
    if (['document', 'paint', 'reconcile', 'checkpoint'].includes(m.type)) {
      requirePanel(m.type === 'document' || paint)
      requirePanel(
        documents &&
          !busy &&
          typeof m.requestId === 'string' &&
          Object.keys(m).sort().join(',') === 'args,requestId,session,type'
      )
      busy = true
      try {
        if (m.type === 'paint') activePaint = { id: m.requestId, cancelled: false }
        const perform = m.type === 'document' ? workspaceController.change : workspaceController[m.type]
        const result = await perform(
          { target: config.target, instance: session, id: m.requestId },
          m.args,
          () => !stop && !failed && !activePaint?.cancelled && Date.now() < until
        )
        requirePanel(Date.now() < until)
        send({ type: 'result', session, result })
      } finally {
        activePaint = undefined
        busy = false
      }
      return
    }
    requirePanel(
      !busy &&
        m.type === 'read' &&
        typeof m.requestId === 'string' &&
        Object.keys(m).sort().join(',') === 'args,requestId,session,type'
    )
    const args = m.args
    const request = { target: config.target, instance: session, id: m.requestId }
    if (args.op === 'assets') {
      requirePanel(paint && config.brushes === true && Object.keys(args).length === 1)
      busy = true
      try {
        const reply = { id: request.id, host: uxp.host.version }
        try {
          reply.assets = await brushes.assets()
        } catch {
          reply.error = 'BRUSH_STATE'
        }
        requirePanel(!failed && Date.now() < until)
        send({ type: 'result', session, result: reply })
      } finally {
        busy = false
      }
      return
    }
    if (args.op === 'pixels') {
      const b = args.bounds
      requirePanel(policy !== 'none' && Object.keys(args).sort().join(',') === 'bounds,key,layer,op,version')
      requirePanel(Object.keys(b).sort().join(',') === 'bottom,left,right,top')
      requirePanel([b.left, b.right, b.top, b.bottom].every(Number.isSafeInteger))
      requirePanel(
        b.left >= 0 &&
          b.top >= 0 &&
          b.right <= 1024 &&
          b.bottom <= 1024 &&
          b.left < b.right &&
          b.top < b.bottom
      )
      requirePanel(policy === 'full' || (b.right - b.left) * (b.bottom - b.top) <= 65536)
      requirePanel(
        typeof args.key === 'string' &&
          typeof args.version === 'string' &&
          (args.layer === null || typeof args.layer === 'string')
      )
      Object.assign(request, { key: args.key, version: args.version, layer: args.layer, bounds: b })
    } else requirePanel(args.op === 'list' && Object.keys(args).length === 1)
    busy = true
    let plane
    try {
      let result
      const perform = async () => {
        requirePanel(!failed && Date.now() < until)
        const reader = documents ? workspaceController.read : readPhotoshop
        result = await reader(request, async (bytes) => {
          plane = new Uint8Array(bytes)
        })
      }
      if (args.op === 'pixels') {
        try {
          await require('photoshop').core.executeAsModal(perform, {
            commandName: 'PS Atelier · Read preview',
          })
        } catch (e) {
          result = { id: request.id, host: uxp.host.version, error: e.number === 9 ? 'BUSY' : 'UNVERIFIED' }
        }
      } else await perform()
      requirePanel(Date.now() < until)
      send({ type: 'result', session, result }, result.frame ? plane : undefined)
    } finally {
      busy = false
    }
  }
  try {
    setStatus('正在连接')
    ws = socket = new WebSocket('ws://localhost:' + config.port + '/atelier/v1')
    deadline(5000)
    ws.onopen = () => {
      try {
        send({
          type: 'hello',
          protocol: 1,
          plugin: config.plugin,
          host: uxp.host.version,
          id: config.id,
          nonce,
          ...(config.project ? { project: 1 } : {}),
          ...(config.edition ? { edition: 1 } : {}),
          ...(config.retouch ? { retouch: 1 } : {}),
          ...(config.documents ? { documents: true } : {}),
          ...(config.paint ? { paint: true, jobs: 2 } : {}),
        })
      } catch {
        close()
      }
    }
    ws.onerror = ws.onclose = close
    ws.onmessage = (e) => handle(e).catch(close)
  } catch {
    close()
  }
}
setup().catch(() => setStatus('初始化失败 · 检查版本和配对'))
