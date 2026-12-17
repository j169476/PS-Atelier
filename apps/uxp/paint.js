// Fixed operation vocabulary. The compiled buffer and the placement target are
// derived locally. Existing layer IDs are never used as putPixels destinations.
function preparePlane(ops, pathFill = false, strokes = false, outlines = false) {
  let compiled
  const area = layout(
    ops,
    pathFill ? (op) => (compiled = geometry.compile(op)) : null,
    strokes ? (op) => (compiled = compileStroke(op)) : null,
    outlines ? (op) => (compiled = compileOutline(op)) : null
  )
  if (!area) throw Error('PROTECTED')
  if (compiled)
    return { ...area, parts: compiled.parts, mask: compiled.mask, rgb: area.brush?.rgb ?? ops[1].rgb }
  const bounds = area.bounds
  if (!bounds) return { ...area, width: 0, height: 0, bytes: null }
  const width = bounds.right - bounds.left,
    height = bounds.bottom - bounds.top
  const bytes = new Uint8Array(area.bufferBytes)
  for (const { bounds: b, rgb } of ops.slice(1)) {
    const rgba = [...rgb, 255]
    for (let y = b.top; y < b.bottom; y++)
      for (let x = b.left; x < b.right; x++) bytes.set(rgba, 4 * ((y - bounds.top) * width + x - bounds.left))
  }
  return { ...area, width, height, bytes }
}
async function performPaint(ctx, doc, operations, plane, alive, deadline, started, requestId) {
  const { app, imaging, constants: C } = require('photoshop')
  const check = (ok, code = 'PROTECTED') => {
    if (!ok) throw Error(code)
  }
  const profile = 'sRGB IEC61966-2.1'
  const entire = { left: 0, top: 0, right: 1024, bottom: 1024 }
  const shape = (l) => [
    l.id,
    l.name,
    l.kind,
    l.visible,
    l.opacity,
    l.allLocked,
    l.pixelsLocked,
    l.positionLocked,
    l.transparentPixelsLocked,
  ]
  const original = Array.from(doc.layers).map(shape)
  const selected = Array.from(doc.activeLayers).map((l) => l.id)
  const version = doc.activeHistoryState.id
  const brush = () =>
    JSON.stringify([
      app.currentTool?.id,
      app.foregroundColor?.rgb?.hexValue,
      app.backgroundColor?.rgb?.hexValue,
    ])
  const tools = brush()
  const guard = () => {
    check(alive() && !ctx.isCancelled, 'CANCELLED')
    check(Date.now() < deadline, 'PLAN_EXPIRED')
    check(app.activeDocument.id === doc.id, 'INACTIVE')
  }
  const rect = (b) => [b.left, b.top, b.right, b.bottom]
  async function read(bounds, layer) {
    const single = bounds.right - bounds.left === 1 && bounds.bottom - bounds.top === 1
    const r = await imaging.getPixels({
      ...(single ? { targetSize: { width: 2, height: 2 } } : {}),
      documentID: doc.id,
      ...(layer ? { layerID: layer.id } : {}),
      sourceBounds: bounds,
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: profile,
      applyAlpha: false,
    })
    const image = r.imageData
    try {
      check(
        image &&
          r.level === 0 &&
          image.colorProfile === profile &&
          [3, 4].includes(image.components) &&
          image.width === (single ? 2 : bounds.right - bounds.left) &&
          image.height === (single ? 2 : bounds.bottom - bounds.top) &&
          rect(r.sourceBounds).every((v, i) => v === rect(bounds)[i])
      )
      const bytes = new Uint8Array(await image.getData({ chunky: true }))
      const data = single ? exactSample(r, bounds, bytes) : bytes
      const n = image.components
      check(data.length === (bounds.right - bounds.left) * (bounds.bottom - bounds.top) * n)
      if (n === 4) return data
      const rgba = new Uint8Array((data.length / n) * 4)
      for (let s = 0, t = 0; s < data.length; s += 3, t += 4) {
        rgba[t] = data[s]
        rgba[t + 1] = data[s + 1]
        rgba[t + 2] = data[s + 2]
        rgba[t + 3] = 255
      }
      return rgba
    } finally {
      if (image) image.dispose()
    }
  }
  function equal(a, b) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  function unchanged(offset) {
    check(JSON.stringify(Array.from(doc.layers).slice(offset).map(shape)) === JSON.stringify(original))
    check(brush() === tools)
  }
  function guardLayer(layer) {
    guard()
    check(
      !original.some((row) => row[0] === layer.id) &&
        doc.layers[0].id === layer.id &&
        doc.activeLayers.length === 1 &&
        doc.activeLayers[0].id === layer.id &&
        layer.kind === 'pixel' &&
        layer.visible &&
        layer.opacity === 100 &&
        !layer.allLocked &&
        !layer.pixelsLocked &&
        !layer.positionLocked &&
        !layer.transparentPixelsLocked &&
        layer.name === operations[0].name
    )
  }
  guard()
  check(
    doc.width === 1024 &&
      doc.artboards?.length === 0 &&
      doc.mode === 'RGBColorMode' &&
      doc.bitsPerChannel === 'bitDepth8' &&
      doc.colorProfileName === profile &&
      doc.height === 1024 &&
      original.length > 0 &&
      selected.length === 1 &&
      !doc.selection.bounds &&
      doc.channels.length === 3 &&
      doc.activeChannels.length === 3 &&
      !original.some((r) => r[1] === operations[0].name)
  )
  const before = await read(entire)
  guard()
  const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'PS Atelier · Paint' })
  check(token != null && token !== 4294967295)
  let layer,
    commit = false,
    cancelled = false,
    phase = 'start',
    paths,
    strokeWidths,
    restoreFailed = false,
    paintedPixels
  try {
    await started()
    if (plane.parts) {
      check(typeof requestId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId))
      paths = usePaths(doc, () => {
        guard()
        if (layer) guardLayer(layer)
      })
    }
    phase = 'create'
    guard()
    layer = await doc.createLayer({ name: operations[0].name })
    phase = 'placement'
    guard()
    check(layer && !original.some((row) => row[0] === layer.id))
    if (doc.layers[0].id !== layer.id) await layer.move(doc.layers[0], C.ElementPlacement.PLACEBEFORE)
    guardLayer(layer)
    const show = !plane.trial && typeof liveToggle !== 'undefined' && liveToggle.checked
    const watch = () => guardLayer(layer)
    phase = 'pixels'
    if (paths) {
      if (show) await previewStroke(doc, layer, operations[1], plane, watch, deadline)
      phase = 'path'
      await paths.draw(
        'Atelier ' + requestId,
        plane.parts,
        operations[1].keep,
        plane.rgb,
        plane.brush ? (owned) => brushes.stroke(operations[1], owned) : undefined,
        show
      )
      phase = 'fill'
      guardLayer(layer)
      const { left, top, right, bottom } = layer.boundsNoEffects
      const b = plane.bounds
      check(
        [left, top, right, bottom].every(Number.isInteger) &&
          left >= b.left &&
          right <= b.right &&
          top >= b.top &&
          bottom <= b.bottom &&
          right > left &&
          bottom > top
      )
      const box = { left, top, right, bottom }
      const raw = await read(box, layer)
      if (plane.brush) {
        phase = 'brush-widths'
        strokeWidths = widths(operations[1].curve, (x, y) => {
          x = Math.floor(x)
          y = Math.floor(y)
          const j = 4 * ((y - top) * (right - left) + x - left)
          return [0, 0, 0, x >= left && x < right && y >= top && y < bottom ? raw[j + 3] : 0]
        })
        check(strokeWidths.every((w) => w > 0))
      }
      phase = 'mask'
      paintedPixels = verifyPathPixels(plane, raw, box, before, await read(entire))
      check(!doc.selection.bounds && layer.blendMode === C.BlendMode.NORMAL)
      paths.unchanged(true)
    } else if (plane.bounds) {
      const image = await imaging.createImageDataFromBuffer(plane.bytes, {
        width: plane.width,
        height: plane.height,
        components: 4,
        chunky: true,
        colorSpace: 'RGB',
        colorProfile: profile,
      })
      try {
        guardLayer(layer)
        await imaging.putPixels({
          documentID: doc.id,
          layerID: layer.id,
          imageData: image,
          replace: true,
          targetBounds: { left: plane.bounds.left, top: plane.bounds.top },
        })
      } finally {
        image.dispose()
      }
      guardLayer(layer)
      phase = 'raw'
      check(rect(layer.boundsNoEffects).every((v, i) => v === rect(plane.bounds)[i]))
      const raw = await read(plane.bounds, layer)
      for (let i = 0; i < raw.length; i += 4) {
        check(raw[i + 3] === plane.bytes[i + 3])
        if (raw[i + 3])
          check(
            raw[i] === plane.bytes[i] &&
              raw[i + 1] === plane.bytes[i + 1] &&
              raw[i + 2] === plane.bytes[i + 2]
          )
      }
    } else {
      const b = layer.boundsNoEffects
      check(!b || b.left >= b.right || b.top >= b.bottom)
    }
    if (!paths) {
      phase = 'composite'
      const expected = before.slice()
      for (const { bounds: b, rgb } of operations.slice(1)) {
        const rgba = [...rgb, 255]
        for (let y = b.top; y < b.bottom; y++)
          for (let x = b.left; x < b.right; x++) expected.set(rgba, (1024 * y + x) * 4)
      }
      check(equal(expected, await read(entire)))
    }
    if (show) await liveFrame(doc, watch, 0)
    phase = 'unchanged'
    unchanged(1)
    guardLayer(layer)
    commit = !plane.trial
    if (plane.trial) plane.measured = strokeWidths
  } catch (e) {
    restoreFailed = e.message === 'BRUSH_RESTORE'
    cancelled = e.message === 'CANCELLED' || ctx.isCancelled || !alive()
    console.warn(
      'Atelier paint rollback',
      phase,
      cancelled ? 'cancel' : 'verification',
      String(e.stack || '').match(/main\.js:\d+:\d+/)?.[0] || ''
    )
  } finally {
    await ctx.hostControl.resumeHistory(token, commit)
  }
  check(!restoreFailed, 'BRUSH_RESTORE')
  check(app.activeDocument.id === doc.id)
  unchanged(commit ? 1 : 0)
  if (paths) paths.unchanged(commit)
  if (commit) {
    check(doc.layers[0].id === layer.id && doc.activeHistoryState.id !== version)
    return {
      outcome: 'committed',
      layerKey: String(layer.id),
      ...(paths ? { pathsVerified: true, paintedPixels } : {}),
      ...(plane.outline ? { outline: plane.outline } : {}),
      ...(plane.brush ? { toolRestored: true, strokeWidths } : {}),
      layerVerified: true,
      structureVerified: true,
      compositeVerified: true,
    }
  }
  check(
    doc.activeHistoryState.id === version &&
      JSON.stringify(selected) === JSON.stringify(Array.from(doc.activeLayers).map((l) => l.id))
  )
  check(equal(before, await read(entire)))
  return { outcome: 'rolledBack', cancelled, structureVerified: true, compositeVerified: true }
}
