// Loaded inside the one-use local bundle. Never edit a pre-existing document.
const { app, core, constants: C, imaging, action } = require('photoshop'),
  u = require('uxp')
const fs = u.storage.localFileSystem,
  out = await fs.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const { mode } = spec
const fx = rangeFixtures(),
  plan = fx.setup(mode),
  { profile, depth, width, height } = plan
const log = { host: u.host.version, mode, plan, status: 'running', phase: 'initial', captures: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (b, m) => {
  if (!b) throw Error(m)
}
const pathOf = (d) => String(d.path).replace(/\\/g, '/')
const pause = (n) => new Promise((resolve) => setTimeout(resolve, n))
const bounds = (b) => b && { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
const all = () => Array.from(app.documents)
const ids = (ds) => ds.map((d) => d.id)
const state = (ds) =>
  JSON.stringify(ds.map((d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0]))
let baseline, initial, original, ctx, doc, entry, ownedId
const intact = () => state(all().filter((d) => baseline.includes(d.id))) === initial
const owns = () =>
  ownedId != null &&
  !baseline.includes(ownedId) &&
  all().length === baseline.length + 1 &&
  app.activeDocument?.id === ownedId &&
  doc?.id === ownedId
function guard() {
  check(!ctx.isCancelled && owns(), 'cancelled or document changed')
  check(
    doc.mode === 'RGBColorMode' &&
      doc.bitsPerChannel === 'bitDepth' + depth &&
      doc.colorProfileName === profile,
    'format changed'
  )
}
async function claim(name, opened) {
  for (let i = 0; i < 15; i++) {
    const extra = all().filter((d) => !baseline.includes(d.id))
    if (extra.length === 1 && extra[0].id === app.activeDocument?.id && extra[0].name === name) {
      doc = extra[0]
      if (opened) check(doc.saved && pathOf(doc) === entry.nativePath.replace(/\\/g, '/'), 'open target')
      ownedId = doc.id
      log[opened ? 'reopenedFormat' : 'createdFormat'] = {
        width: doc.width,
        height: doc.height,
        depth: doc.bitsPerChannel,
        profile: doc.colorProfileName,
        mode: doc.mode,
      }
      guard()
      if (mode !== 'boards' || !opened) check(doc.width === width && doc.height === height, 'dimensions')
      check(intact(), 'original state')
      return
    }
    await pause(50)
  }
  throw Error('identity timeout')
}
async function close() {
  if (!owns()) return
  if (
    (!spec.replay && doc.name === spec.id) ||
    (doc.saved && entry && pathOf(doc) === entry.nativePath.replace(/\\/g, '/'))
  ) {
    await doc.closeWithoutSaving()
    ownedId = null
    doc = null
  }
}
async function layer(name) {
  guard()
  const l = await doc.createLayer({ name })
  guard()
  check(l && doc.activeLayers.length === 1 && l.id === doc.activeLayers[0].id && l.name === name, 'new layer')
  return l
}
async function put(l, t, replace = true) {
  guard()
  const im = await imaging.createImageDataFromBuffer(t.data, {
    width: t.width,
    height: t.height,
    components: t.n,
    colorSpace: 'RGB',
    colorProfile: profile,
    fullRange: !!t.full,
    chunky: true,
  })
  try {
    guard()
    check(doc.activeLayers.length === 1 && doc.activeLayers[0].id === l.id, 'write target')
    await imaging.putPixels({
      documentID: doc.id,
      layerID: l.id,
      imageData: im,
      replace,
      targetBounds: { left: t.b.left, top: t.b.top },
    })
  } finally {
    im.dispose()
  }
}
async function read(b, options = {}) {
  guard()
  const { l, full = false, space = profile, bits = depth, size } = options
  const result = await imaging.getPixels({
    documentID: doc.id,
    ...(l ? { layerID: l.id } : {}),
    sourceBounds: b,
    ...(size ? { targetSize: size } : {}),
    colorSpace: 'RGB',
    colorProfile: space,
    componentSize: bits,
    applyAlpha: false,
  })
  const im = result.imageData
  try {
    const data = await im.getData({ chunky: true, fullRange: full })
    const meta = {
      width: im.width,
      height: im.height,
      components: im.components,
      bits: im.componentSize,
      profile: im.colorProfile,
      level: result.level,
      bounds: bounds(result.sourceBounds),
      bytes: data.byteLength,
      full,
    }
    check(
      data.length === im.width * im.height * im.components &&
        [3, 4].includes(im.components) &&
        im.componentSize === bits &&
        im.colorProfile === space &&
        data.byteLength === data.length * (bits / 8),
      'pixel format'
    )
    return { meta, data }
  } finally {
    im.dispose()
  }
}
async function capture(name, b, options = {}) {
  const { meta, data } = await read(b, options)
  const file = await out.createFile(name + '.bin', { overwrite: false })
  await file.write(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), {
    format: u.storage.formats.binary,
  })
  log.captures.push({ name, ...meta })
}
const whole = () => fx.rect(0, 0, doc.width, doc.height)
function shape() {
  const tree = (l) => ({
    name: l.isBackgroundLayer ? 'background' : l.name,
    children: l.layers ? Array.from(l.layers).map(tree) : [],
    bounds: bounds(l.boundsNoEffects),
  })
  return {
    layers: Array.from(doc.layers).map(tree),
    paths: doc.pathItems.length,
    boards: doc.artboards.length,
  }
}
async function persist(inspect, format = 'psd') {
  if (spec.replay) {
    entry = await (await fs.getPluginFolder()).getEntry('sample.' + format)
    log.replay = true
  } else {
    guard()
    log.shape = shape()
    log.phase = 'before'
    await inspect('before')
    guard()
    log.phase = 'save'
    entry = await out.createFile('sample.' + format, { overwrite: false })
    guard()
    await doc.saveAs[format](entry, { layers: true, embedColorProfile: true }, false)
    guard()
    check(doc.saved && pathOf(doc) === entry.nativePath.replace(/\\/g, '/'), 'save target')
    await close()
    check(!ownedId && intact() && all().length === baseline.length, 'close')
  }
  log.phase = 'open'
  check(!ctx.isCancelled, 'cancelled')
  await app.open(entry)
  await claim(entry.name, true)
  log.reopenedShape = shape()
  log.phase = 'after'
  await inspect('after')
  guard()
  check(doc.saved, 'reopen modified')
  log.reopened = true
}
async function chart() {
  const blocks = fx.chart(mode)
  if (!spec.replay)
    for (const [i, t] of blocks.entries()) {
      log.phase = 'ink-' + i
      const l = await layer('Plate-' + i)
      await put(l, t)
    }
  await persist(async (stage) => {
    for (const [i, t] of blocks.entries()) {
      const l = Array.from(doc.layers).find((item) => item.name === 'Plate-' + i)
      check(l, 'missing plate')
      await capture(stage + '-layer' + i, t.b, { l })
      if (depth === 16) await capture(stage + '-full' + i, t.b, { l, full: true })
    }
    await capture(stage + '-native', whole())
    await capture(stage + '-preview', whole(), { bits: 8, space: fx.srgb })
  })
}

async function placeMarks(w, h, index, board) {
  const marks = fx.marks(w, h, index)
  for (const [i, t] of marks.entries()) {
    const l = await layer('Mark-' + index + '-' + i)
    if (board && !Array.from(board.layers).some((q) => q.id === l.id)) {
      guard()
      await l.move(board, C.ElementPlacement.PLACEINSIDE)
      check(
        Array.from(board.layers).some((q) => q.id === l.id),
        'board child'
      )
    }
    const b = t.b
    if (board) {
      const r = await boardRect(board)
      t.b = boardCrop(r, b)
    }
    await put(l, t)
  }
}
async function zoom(z) {
  guard()
  await play({
    _obj: 'setPanZoom',
    _target: [{ _ref: 'document', _id: doc.id }],
    x: { _unit: 'pixelsUnit', _value: doc.width / 2 },
    y: { _unit: 'pixelsUnit', _value: doc.height / 2 },
    z: { _unit: 'percentUnit', _value: z / 100 },
    resize: false,
    animate: false,
  })
  await pause(80)
  guard()
  return doc.zoom
}
async function large() {
  log.phase = 'marks'
  if (!spec.replay) await placeMarks(width, height, 0)
  await persist(async (stage) => {
    log[stage + 'Zoom'] = []
    for (const z of [12.5, 100]) {
      const level = await zoom(z)
      log[stage + 'Zoom'].push(level)
      for (const [i, t] of fx.marks(width, height).entries())
        await capture(stage + '-z' + Math.round(z) + '-' + i, t.b)
    }
    await capture(stage + '-full', whole())
    await capture(stage + '-thumb', whole(), { size: { width: 2048, height: 16 } })
  }, 'psb')
}
async function play(obj) {
  guard()
  const [r] = await action.batchPlay([{ ...obj, _options: { dialogOptions: 'dontDisplay' } }], {})
  if (r._obj === 'error') throw Error(r.message + ' ' + r.result)
  return r
}
async function boardRect(l) {
  const r = await play({
    _obj: 'get',
    _target: [{ _property: 'artboard' }, { _ref: 'layer', _id: l.id }, { _ref: 'document', _id: doc.id }],
  })
  return bounds(r.artboard.artboardRect)
}
async function boards() {
  const areas = [fx.rect(0, 0, 320, 240), fx.rect(400, 48, 256, 192)]
  if (!spec.replay) {
    log.events = []
    for (const [i, b] of areas.entries()) {
      log.phase = 'board-' + i
      const name = 'Board-' + i
      await play({
        _obj: 'make',
        _target: [{ _ref: 'artboardSection' }],
        using: { _obj: 'artboardSection', name, artboardRect: { _obj: 'classFloatRect', ...b } },
      })
      const l = doc.activeLayers[0]
      const made = await boardRect(l)
      if (Object.keys(b).some((k) => b[k] !== made[k])) {
        const prev = await play({
          _obj: 'get',
          _target: [
            { _property: 'artboard' },
            { _ref: 'layer', _id: l.id },
            { _ref: 'document', _id: doc.id },
          ],
        })
        await play({
          _obj: 'editArtboardEvent',
          _target: [{ _ref: 'layer', _id: l.id }],
          artboard: { ...prev.artboard, artboardRect: { _obj: 'classFloatRect', ...b } },
        })
      }
      log.events.push({
        made,
        area: await boardRect(l),
        name: l.name,
        w: doc.width,
        h: doc.height,
        children: l.layers.length,
        count: doc.artboards.length,
      })
      check(
        doc.artboards.length === i + 1 && Object.keys(b).every((k) => b[k] === log.events[i].area[k]),
        'board layout'
      )
      if (l.name !== name) {
        guard()
        l.name = name
      }
    }
    for (const [i, b] of areas.entries()) {
      log.phase = 'place-' + i
      const l = Array.from(doc.artboards).find((k) => k.name === 'Board-' + i)
      check(l, 'missing board')
      await placeMarks(b.right - b.left, b.bottom - b.top, i, l)
    }
  }
  await persist(async (stage) => {
    log[stage + 'Areas'] = []
    log[stage + 'Canvas'] = whole()
    for (const [i, area] of areas.entries()) {
      const l = Array.from(doc.artboards).find((k) => k.name === 'Board-' + i)
      const b = await boardRect(l)
      log[stage + 'Areas'].push(b)
      for (const [j, t] of fx.marks(area.right - area.left, area.bottom - area.top, i).entries()) {
        const child = Array.from(l.layers).find((k) => k.name === 'Mark-' + i + '-' + j)
        check(child, 'lost mark')
        await capture(stage + '-child' + i + '-' + j, boardCrop(b, t.b), { l: child })
      }
    }
    for (const z of [50, 150]) {
      const v = await zoom(z)
      log[stage + 'Zoom' + z] = v
      await capture(stage + '-full' + z, fx.rect(0, 0, 656, 240))
    }
    await capture(stage + '-thumb', fx.rect(0, 0, 656, 240), { size: { width: 328, height: 120 } })
  })
}
async function perf() {
  const l = await layer('Tile')
  const x = width - 288,
    y = height - 320
  const writes = { 10: [], 100: [], 500: [] },
    reads = { tile: [], thumb: [], full: [] }
  const n = 100
  const inspect = async (kind, warm) => {
    const b = kind === 'tile' ? fx.rect(x, y, 256, 256) : whole()
    const t = Date.now()
    const { meta, data } = await read(b, kind === 'thumb' ? { size: { width: 256, height: 256 } } : {})
    const elapsed = Date.now() - t
    const edge = kind === 'full' ? width : 256
    check(meta.width === edge && meta.height === edge && meta.components === 4, 'performance read size')
    const sample = kind === 'full' ? 4 * (y * width + x) : 0
    check(data[sample] === 255 && data[sample + 3] === 255, 'paper pixel')
    if (kind !== 'thumb') {
      const stride = edge * 4,
        p = sample + (probe.y * stride + probe.x * 4)
      for (let j = 0; j < 3; j++) check(data[p + j] === probe.rgb[j], 'stale tile')
    }
    if (!warm) reads[kind].push({ ms: elapsed, bytes: meta.bytes })
  }
  let probe
  log.phase = 'batches'
  for (let i = -3; i < n; i++) {
    const count = [10, 100, 500][(i + 3) % 3]
    const start = Date.now()
    const t = fx.workload(count, i + 3, x, y)
    await put(l, t)
    const elapsed = Date.now() - start
    if (i >= 0) writes[count].push(elapsed)
    if (i === n - 1) {
      const at = t.data.findIndex((c) => c !== 255)
      check(at >= 0 && at % 3 === 0, 'control')
      probe = { x: (at / 3) % 256, y: Math.floor(at / 768), rgb: [...t.data.slice(at, at + 3)] }
    }
  }
  log.writes = writes
  log.phase = 'readback'
  await publish()
  for (let i = -2; i < 30; i++) {
    for (const kind of ['tile', 'thumb', 'full']) await inspect(kind, i < 0)
  }
  log.reads = reads
  log.shape = shape()
  check(log.shape.layers.length === 2 && log.shape.paths === 0, 'layer growth')
  await capture('last', fx.rect(x, y, 256, 256), { l })
}
await publish()
try {
  check(photoshopVersions.includes(log.host), 'unsupported host')
  await core.executeAsModal(
    async (c) => {
      ctx = c
      baseline = ids(all())
      initial = state(all())
      original = app.activeDocument?.id
      try {
        if (!spec.replay) {
          log.phase = 'new'
          await app.documents.add({
            name: spec.id,
            width,
            height,
            resolution: 72,
            mode: C.NewDocumentMode.RGB,
            fill: mode === 'boards' ? C.DocumentFill.TRANSPARENT : C.DocumentFill.WHITE,
            depth,
            profile,
          })
          await claim(spec.id, false)
          check(doc.layers.length === 1 && doc.pathItems.length === 0 && !doc.selection.bounds, 'not blank')
        }
        if (['depth', 'wide', 'mixed'].includes(mode)) await chart()
        else if (mode === 'large') await large()
        else if (mode === 'boards') await boards()
        else {
          check(!spec.replay, 'unsupported replay')
          await perf()
        }
      } finally {
        await close()
        log.originalsIntact =
          intact() && all().length === baseline.length && app.activeDocument?.id === original
      }
      check(log.originalsIntact, 'original documents')
      log.status = 'captured'
      log.phase = 'done'
    },
    { commandName: 'Atelier · Isolated range test' }
  )
} catch (e) {
  log.status = 'failed'
  log.error = String(e)
  log.where = String(e.stack).slice(0, 280)
}
await publish()
