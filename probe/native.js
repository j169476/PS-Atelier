const input = await u.storage.localFileSystem.getPluginFolder()
const path = (x) => String(x).replace(/\\/g, '/')
const px = (n) => ({ _unit: 'pixelsUnit', _value: n })
function adjustmentType(o) {
  if (o.type === 'brightness')
    return { _obj: 'brightnessEvent', brightness: o.brightness, contrast: o.contrast, useLegacy: false }
  const channel = { _ref: 'channel', _enum: 'channel', _value: 'composite' }
  const presetKind = { _enum: 'presetKindType', _value: 'presetKindCustom' }
  if (o.type === 'curves') {
    const curve = o.points.map(([horizontal, vertical]) => ({ _obj: 'paint', horizontal, vertical }))
    return { _obj: 'curves', presetKind, adjustment: [{ _obj: 'curvesAdjustment', channel, curve }] }
  }
  check(o.type === 'levels', 'INVALID_ADJUSTMENT')
  return {
    _obj: 'levels',
    presetKind,
    adjustment: [{ _obj: 'levelsAdjustment', channel, input: o.input, gamma: o.gamma, output: o.output }],
  }
}
function line(points) {
  const s = new app.SubPathInfo()
  s.closed = false
  s.operation = C.ShapeOperation.SHAPEXOR
  s.entireSubPath = points.map((a) => {
    const p = new app.PathPointInfo()
    p.kind = C.PointKind.CORNERPOINT
    p.anchor = p.leftDirection = p.rightDirection = a
    return p
  })
  return s
}
async function preset(d, o, item, pin) {
  const saved = await brushState()
  const name = 'Atelier-' + Date.now()
  pin()
  d.pathItems.add(name, [line(o.points)])
  const curve = d.pathItems.getByName(name)
  check(curve)
  let effective
  try {
    if (o.type === 'smudge') {
      await run({ _obj: 'select', _target: [{ _ref: 'smudgeTool' }] })
      check((await get('tool')).tool._enum === 'smudgeTool', 'NOT_SMUDGE_TOOL')
    } else {
      await select(item.name)
      pin()
      effective = await settings(o.over)
    }
    if (app.foregroundColor.rgb.hexValue !== saved.f) app.foregroundColor = saved.fg
    if (app.backgroundColor.rgb.hexValue !== saved.g) app.backgroundColor = saved.bg
    check(
      app.foregroundColor.rgb.hexValue === saved.f && app.backgroundColor.rgb.hexValue === saved.g,
      'COLOR_DRIFT'
    )
    pin()
    await curve.strokePath(o.type === 'smudge' ? 'smudgeTool' : C.ToolType.BRUSH, !!o.pressure)
    pin()
  } finally {
    await restoreBrush(saved)
  }
  pin()
  await curve.remove()
  return item ? { effective, preset: item.name } : {}
}
async function marks(doc, l, o) {
  const { imageData: im } = await imaging.getPixels({
    documentID: doc.id,
    layerID: l.id,
    sourceBounds: o.box,
    componentSize: 8,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1',
    applyAlpha: false,
  })
  try {
    const raw = new Uint8Array(await im.getData({ chunky: true }))
    let pixels = 0
    for (let j = 0; j < raw.length; j += im.components)
      if (im.components === 3 || raw[j + 3]) pixels++
      else raw.fill(0, j, j + 3)
    check(pixels > 0, 'NO_MARK')
    return { pixels, digest: hex(nacl.hash(raw)).slice(0, 32) }
  } finally {
    im.dispose()
  }
}
// Closing the last document can leave a transient tool revision. Only observe
// the host here, and still require an exact match with the original snapshot.
async function toolRestored(initial) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, 100))
    if ((await controller.snapshot()).revision === initial.revision) return true
  }
  return false
}
async function execute(ctx) {
  const before = state(),
    old = Array.from(app.documents, (d) => d.id)
  let doc, entry, items
  const ours = () =>
    doc &&
    app.activeDocument?.id === doc.id &&
    !old.includes(doc.id) &&
    app.documents.length === old.length + 1 &&
    path(doc.path) === path(entry.nativePath)
  const guard = () =>
    check(
      ours() &&
        !ctx.isCancelled &&
        Math.abs(doc.width - spec.width) < 0.001 &&
        Math.abs(doc.height - spec.height) < 0.001 &&
        doc.mode === 'RGBColorMode' &&
        doc.bitsPerChannel === 'bitDepth8',
      'DOCUMENT_MISMATCH'
    )
  async function open(file) {
    check(before === state(), 'DOCUMENT_DRIFT')
    entry = file
    const token = u.storage.localFileSystem.createSessionToken(file)
    const [opened] = await action.batchPlay(
      [
        {
          _obj: 'open',
          null: { _path: token, _kind: 'local' },
          _options: { dialogOptions: 'silent' },
        },
      ],
      {}
    )
    check(opened?.result !== -25010, 'SCRATCH_DISK_FULL')
    check(opened && opened._obj !== 'error' && !(opened.result < 0), 'OPEN_FAILED')
    for (let n = 0; n <= 40; n++) {
      doc = app.activeDocument
      if (ours() || ctx.isCancelled) break
      await new Promise((done) => setTimeout(done, 75))
    }
    guard()
    check(doc.saved && !doc.selection.bounds, 'UNSAFE_DOCUMENT')
  }
  async function close() {
    if (ours()) {
      await doc.closeWithoutSaving()
      doc = null
    }
  }
  const roots = () => JSON.stringify(Array.from(doc.layers, (l) => l.id))
  async function activate(l) {
    guard()
    await run({ _obj: 'select', _target: [{ _ref: 'layer', _id: l.id }], makeVisible: false })
    guard()
    check(doc.activeLayers.length === 1 && doc.activeLayers[0].id === l.id, 'LAYER_DRIFT')
  }
  async function top(l, o) {
    guard()
    check(l && !l.isBackgroundLayer && !l.allLocked, 'LAYER_LOCKED')
    if (doc.layers[0].id !== l.id) await l.move(doc.layers[0], C.ElementPlacement.PLACEBEFORE)
    await activate(l)
    check(doc.layers[0].id === l.id, 'LAYER_ORDER')
    if (l.name !== o.name) l.name = o.name
    check(l.visible && !l.isClippingMask, 'INVALID_LAYER')
  }
  async function duplicate(o) {
    const all = (ls) => Array.from(ls).flatMap((l) => (l.kind === 'group' ? [l, ...all(l.layers)] : [l]))
    const matches = all(doc.layers).filter((l) => l.name === o.source)
    const src = matches[0]
    check(matches.length === 1 && src.kind === 'pixel' && src.visible && !src.isClippingMask, 'INVALID_LAYER')
    await activate(src)
    const l = await src.duplicate()
    check(l.id !== src.id, 'DUPLICATE_FAILED')
    await top(l, o)
    if (o.type === 'smudge') return l
    if (o.type === 'smartBlur') {
      await run({ _obj: 'newPlacedLayer' })
      guard()
      const smart = doc.activeLayers[0]
      check(smart.id !== src.id, 'INVALID_LAYER')
      await top(smart, o)
      await run({ _obj: 'gaussianBlur', radius: px(o.radius) })
      return smart
    }
    const b = l.bounds
    if (o.dx || o.dy) await l.translate(o.dx, o.dy)
    guard()
    check(l.bounds.left === b.left + o.dx && l.bounds.top === b.top + o.dy, 'TRANSLATION_DRIFT')
    if (o.feather && !o.reuseMask) {
      log.phase = 'transparency'
      await run({
        _obj: 'set',
        _target: [{ _ref: 'channel', _property: 'selection' }],
        to: { _ref: 'channel', _enum: 'channel', _value: 'transparencyEnum' },
      })
      guard()
      check(doc.selection.bounds, 'EMPTY_SELECTION')
      log.phase = 'mask'
      await run({
        _obj: 'make',
        new: { _class: 'channel' },
        at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
        using: { _enum: 'userMaskEnabled', _value: 'revealSelection' },
      })
      guard()
    }
    if (o.feather) {
      log.phase = 'feather'
      await run({
        _obj: 'set',
        _target: [{ _ref: 'layer', _id: l.id }],
        to: { _obj: 'layer', userMaskFeather: px(o.feather) },
      })
    }
    return l
  }
  async function edit(o) {
    guard()
    check(!doc.selection.bounds, 'UNSAFE_DOCUMENT')
    let l,
      info = {}
    if (o.type === 'group') {
      const fromLayers = Array.from(doc.layers).slice(0, log.results.length)
      check(
        fromLayers.length === log.results.length &&
          fromLayers.every((l, i) => l.id === log.results[fromLayers.length - 1 - i].id),
        'GROUP_DRIFT'
      )
      l = await doc.createLayerGroup({ name: o.name, fromLayers })
      await top(l, o)
    } else if (o.source) {
      l = await duplicate(o)
      if (o.type === 'duplicate') info = { dx: o.dx, dy: o.dy }
      if (o.type === 'smudge') {
        const pin = () => {
          guard()
          check(
            doc.activeLayers.length === 1 && doc.activeLayers[0].id === l.id && !l.pixelsLocked,
            'LAYER_LOCKED'
          )
        }
        info.beforeDigest = (await marks(doc, l, o)).digest
        await preset(doc, o, null, pin)
        check((await marks(doc, l, o)).digest !== info.beforeDigest, 'NO_MARK')
      }
    } else if (o.type === 'brightness' || o.type === 'curves' || o.type === 'levels') {
      await run({
        _obj: 'make',
        _target: [{ _ref: 'adjustmentLayer' }],
        using: {
          _obj: 'adjustmentLayer',
          name: o.name,
          type: adjustmentType(o),
        },
      })
      l = doc.activeLayers[0]
      await top(l, o)
      // Photoshop can focus the new layer mask and retain its grayscale
      // swatches on close. Leave our disposable RGB document on the composite.
      guard()
      await run({ _obj: 'select', _target: [{ _ref: 'channel', _enum: 'channel', _value: 'RGB' }] })
      guard()
    } else {
      l = await doc.createLayer({ name: o.name })
      await top(l, o)
      const pin = () => {
        guard()
        brushTarget(doc, l.id, o.name)
      }
      pin()
      if (o.type === 'preset') info = await preset(doc, o, items[o.index], pin)
      else if (o.points) {
        const nib = liveNib(
          o.points,
          [
            [0, o.size],
            [1, o.size],
          ],
          o.color,
          o.box
        )
        await liveWrite(doc, l, o.box, nib.advance(1), pin)
      }
      pin()
    }
    guard()
    if (o.opacity) l.opacity = o.opacity
    if (o.blend) l.blendMode = C.BlendMode[o.blend.toUpperCase()]
    return { name: o.name, id: l.id, type: o.type, ...info }
  }
  async function inspect() {
    guard()
    const rows = []
    const grouped = spec.ops[spec.ops.length - 1].type === 'group'
    if (grouped)
      check(
        doc.layers[0].kind === 'group' && doc.layers[0].layers.length === spec.ops.length - 1,
        'GROUP_DRIFT'
      )
    for (const [i, o] of spec.ops.entries()) {
      const l = grouped
        ? o.type === 'group'
          ? doc.layers[0]
          : doc.layers[0].layers[spec.ops.length - 2 - i]
        : doc.layers[spec.ops.length - 1 - i]
      check(l && l.id === log.results[i].id && l.name === o.name && l.visible && !l.allLocked, 'REOPEN_DRIFT')
      if (o.type === 'paint' || o.type === 'preset')
        check(
          l.kind === 'pixel' && !l.pixelsLocked && !l.transparentPixelsLocked && !l.locked,
          'LAYER_LOCKED'
        )
      const b = l.bounds
      rows.push({
        kind: l.kind,
        opacity: l.opacity,
        blend: l.blendMode,
        bounds: [b.left, b.top, b.right, b.bottom],
        ...(o.box ? await marks(doc, l, o) : {}),
      })
    }
    return rows
  }
  const initialTool = await controller.snapshot()
  const foreground = app.foregroundColor,
    background = app.backgroundColor
  const fg = foreground.rgb.hexValue,
    bg = background.rgb.hexValue
  try {
    check(photoshopVersions.includes(u.host.version), 'HOST_VERSION')
    const brushes = spec.ops.filter((o) => o.type === 'preset')
    if (brushes.length) {
      items = await catalogue()
      for (const o of brushes) {
        check(o.revision === log.revision, 'STALE_ASSET')
        check(items[o.index]?.unique, 'BRUSH_AMBIGUOUS')
      }
    }
    log.phase = 'open'
    await publish()
    await open(await input.getEntry('source.psd'))
    if (spec.delivery) {
      guard()
      const active=doc.activeLayers[0]
      log.active=active?.id
      check(doc.activeLayers.length===1 && active.id===spec.delivery && doc.layers[0].id===active.id && active.kind==='pixel' && active.visible && !active.allLocked && !active.pixelsLocked && !active.transparentPixelsLocked && !active.locked,'HANDOFF_LAYER')
      const layers=[]
      let groups=0
      function inspectTree(list){
        for(const l of list){
          if(l.kind==='group'){groups++;inspectTree(Array.from(l.layers))}
          else layers.push([l.id,l.visible])
        }
      }
      inspectTree(Array.from(doc.layers))
      log.groups=groups
      log.deliveryLayers=layers
      const { imageData: im }=await imaging.getPixels({documentID:doc.id,sourceBounds:{left:0,top:0,right:spec.width,bottom:spec.height},componentSize:8,colorSpace:'RGB',colorProfile:'sRGB IEC61966-2.1',applyAlpha:false})
      try{
        check(im.width===spec.width&&im.height===spec.height&&[3,4].includes(im.components),'SIZE_DRIFT')
        const raw=new Uint8Array(await im.getData({chunky:true}))
        const rgba=new Uint8Array(im.width*im.height*4)
        for(let i=0,j=0;i<rgba.length;i+=4,j+=im.components){
          const a=im.components===3?255:raw[j+3]
          if(a){rgba[i]=raw[j];rgba[i+1]=raw[j+1];rgba[i+2]=raw[j+2];rgba[i+3]=a}
        }
        log.rgba=hex(nacl.hash(rgba))
      } finally { im.dispose() }
      // Test the selection Photoshop actually restored, on the disposable
      // plugin copy only. Close without saving even after successful readback.
      if (spec.testPaint) {
        const pin=()=>{guard();brushTarget(doc,active.id,active.name)}
        pin()
        const box={left:0,top:0,right:16,bottom:16}
        const nib=liveNib([[3,3],[12,10]],[[0,2],[1,2]],[36,138,187],box)
        await liveWrite(doc,active,box,nib.advance(1),pin)
        pin()
        log.testPixels=(await marks(doc,active,{box})).pixels
      }
      log.reopened=true
      return
    }
    if (spec.audit) {
      const snapshot = async (skip) => {
        const rows = []
        const walk = (ls, p = 0) => {
          for (const l of ls) {
            rows.push([l.id, p, l.name, l.kind, l.visible, l.opacity, l.blendMode, l.isClippingMask])
            if (l.kind === 'group') walk(Array.from(l.layers), l.id)
          }
        }
        walk(Array.from(doc.layers).slice(skip))
        return rows
      }
      const original = await snapshot(0)
      log.originalGroupClips = original.filter((l) => l[3] === 'group' && l[7]).length
      await close()
      log.phase = 'verify-copy'
      await publish()
      await open(await input.getEntry('edited.psd'))
      const retained = await snapshot(1)
      log.retainedGroupClips = retained.filter((l) => l[3] === 'group' && l[7]).length
      log.retained = retained.length
      check(JSON.stringify(original) === JSON.stringify(retained), 'STACK_DRIFT')
      log.results = [{ name: spec.ops[0].name, id: spec.audit.id, type: 'paint' }]
      const [reopened] = await inspect()
      log.results[0] = { ...log.results[0], ...reopened }
      log.reopened = true
      return
    }
    const start = doc.activeHistoryState,
      stack = roots(),
      paths = doc.pathItems.length
    const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'Atelier · Native edit' })
    check(token != null && token !== 4294967295, 'HISTORY_FAILED')
    let done = false
    log.results = []
    try {
      for (const o of spec.ops) {
        log.phase = o.type
        log.results.push(await edit(o))
      }
      guard()
      check(doc.pathItems.length === paths && !doc.selection.bounds, 'PATH_DRIFT')
      done = true
    } finally {
      await ctx.hostControl.resumeHistory(token, done)
    }
    log.phase = 'inspect'
    const end = doc.activeHistoryState,
      expected = await inspect()
    log.phase = 'undo'
    check(start.id !== end.id, 'HISTORY_FAILED')
    doc.activeHistoryState = start
    check(doc.activeHistoryState.id === start.id && stack === roots(), 'UNDO_DRIFT')
    log.undo = true
    log.phase = 'redo'
    doc.activeHistoryState = end
    check(
      doc.activeHistoryState.id === end.id && JSON.stringify(expected) === JSON.stringify(await inspect()),
      'REDO_DRIFT'
    )
    log.redo = true
    log.phase = 'save'
    await publish()
    const file = await out.createFile('result.psd', { overwrite: false })
    await doc.saveAs.psd(file, { layers: true, embedColorProfile: true }, false)
    entry = file
    guard()
    check(doc.saved, 'SAVE_FAILED')
    await close()
    log.phase = 'reopen'
    await publish()
    await open(file)
    const reopened = await inspect()
    check(
      JSON.stringify(expected) === JSON.stringify(reopened) && doc.pathItems.length === paths,
      'REOPEN_DRIFT'
    )
    log.results = log.results.map((r, i) => ({ ...r, ...reopened[i] }))
    log.reopened = true
  } finally {
    await close()
    log.originalsIntact = state() === before
    if (log.originalsIntact && spec.ops.some((o) => ['brightness', 'curves', 'levels'].includes(o.type))) {
      if (app.foregroundColor.rgb.hexValue !== fg) app.foregroundColor = foreground
      if (app.backgroundColor.rgb.hexValue !== bg) app.backgroundColor = background
    }
    log.restored = log.restored !== false && (await toolRestored(initialTool))
    log.originalsIntact = log.originalsIntact && state() === before
  }
  check(log.originalsIntact, 'DOCUMENT_DRIFT')
}
await publish()
try {
  await core.executeAsModal(execute, { commandName: 'Atelier · Native edit' })
  log.phase = 'done'
  log.status = 'captured'
} catch (e) {
  log.status = 'failed'
  log.error = log.error || (/^[A-Z_]+$/.test(e.message) ? e.message : 'HOST_UNVERIFIED')
  log.where = String(e.stack).slice(0, 300)
}
await publish()
