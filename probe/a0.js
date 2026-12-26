async function historyChecks(doc, control) {
  const evidence = (log.history = {})
  const baseline = doc.layers.length
  for (const test of ['cancel', 'fault', 'commit']) {
    const token = await control.suspendHistory({ documentID: doc.id, name: 'A0 ' + test })
    let commit = false,
      added = false
    try {
      await doc.createLayer({ name: 'A0 TEMP' })
      added = doc.layers.length === baseline + 1
      if (test === 'fault') throw new Error('injected')
      commit = test === 'commit'
    } catch (e) {
      if (test !== 'fault' || e.message !== 'injected') throw e
      evidence.injected = true
    } finally {
      await control.resumeHistory(token, commit)
    }
    evidence[test] = { added, after: doc.layers.length }
    check(added && doc.layers.length === baseline + Number(commit), test + ' history mismatch')
  }
  await command({ _obj: 'select', _target: [{ _ref: 'historyState', _enum: 'ordinal', _value: 'previous' }] })
  evidence.undo = doc.layers.length
  check(evidence.undo === baseline, 'Undo failed')
}
async function calibration(doc) {
  const grid = await doc.createLayer({ name: 'A0 Grid' })
  await put(doc, grid, gridPixels(), 1024, 1024, 0, 0)
  const offset = await doc.createLayer({ name: 'A0 Offset 50%' })
  await put(doc, offset, pattern(64, 32, [224, 84, 48, 128]), 64, 32, 116, 420)
  for (let i = 0; i < 4; i++) {
    const contents =
      '0' +
      (i + 1) +
      '     ' +
      (i < 2 ? 'HARD ROUND' : 'PRESSURE SIZE') +
      '     /     ' +
      (i % 2 ? 'ON' : 'OFF')
    await doc.createTextLayer({
      name: 'Label ' + (i + 1),
      contents,
      fontSize: 18,
      fontName: 'Arial-BoldMT',
      position: { x: 64 + (i % 2) * 512, y: 58 + Math.floor(i / 2) * 512 },
    })
  }
  const empty = await doc.createLayer({ name: 'A0 Empty' })
  try {
    guard(doc, offset)
  } catch (e) {
    log.rejectedStaleLayer = e.message === 'Wrong layer'
  }
  check(log.rejectedStaleLayer, 'Stale layer accepted')
  const roi = { left: 96, top: 400, right: 224, bottom: 480 }
  await read(doc, 'compositeHalf', null, null, { width: 512 })
  await read(doc, 'offsetNearHalf', offset, null, { width: 33 })
  await read(doc, 'localNearHalf', null, roi, { width: 65 })
  for (const [name, layer, region] of [
    ['blank', empty],
    ['offset', offset],
    ['crop', offset, roi],
    ['local', null, roi],
  ]) {
    for (const half of [false, true]) {
      const key = name + (half ? 'Half' : '')
      try {
        await read(
          doc,
          key,
          layer,
          region,
          half ? { width: layer === offset ? 32 : region ? 64 : 512 } : null
        )
      } catch (e) {
        if (layer !== empty) throw e
        log.reads[key] = { error: describe(e) }
      }
    }
  }
}
// Isolate the extra Q03 fixtures in a history state that never goes into the PSD.
async function edges(doc, control) {
  const layers = doc.layers.length
  const token = await control.suspendHistory({ documentID: doc.id, name: 'Q03 temporary fixtures' })
  try {
    const layer = await doc.createLayer({ name: 'Q03 negative offset' })
    await put(doc, layer, pattern(64, 32, [22, 170, 78, 255]), 64, 32, -16, -8)
    const rect = { left: 0, top: 0, right: 64, bottom: 32 }
    await read(doc, 'negative', layer)
    await read(doc, 'clipped', layer, rect)
    await read(doc, 'visible', null, rect)
    const mask = new Uint8Array(64 * 32)
    for (let i = 0; i < mask.length; i++) mask[i] = i % 64 < 24 ? 0 : 255
    const gray = await imaging.createImageDataFromBuffer(mask, {
      width: 64,
      height: 32,
      components: 1,
      colorSpace: 'Grayscale',
      colorProfile: 'Gray Gamma 2.2',
    })
    const target = { documentID: doc.id, layerID: layer.id }
    try {
      await imaging.putLayerMask({
        ...target,
        imageData: gray,
        replace: true,
        targetBounds: { left: 0, top: 0 },
      })
    } finally {
      gray.dispose()
    }
    const raw = await imaging.getLayerMask({ ...target, sourceBounds: rect })
    try {
      const samples = await raw.imageData.getData()
      log.mask = [samples[4], samples[36]]
    } finally {
      raw.imageData.dispose()
    }
    await read(doc, 'masked', null, rect)
    await read(doc, 'maskLayer', layer, rect)
    guard(doc, layer)
    await command({
      _obj: 'set',
      _target: [{ _property: 'layerEffects' }, { _ref: 'layer', _id: layer.id }],
      to: {
        _obj: 'layerEffects',
        solidFill: {
          _obj: 'solidFill',
          enabled: true,
          mode: { _enum: 'blendMode', _value: 'normal' },
          opacity: { _unit: 'percentUnit', _value: 100 },
          color: { _obj: 'RGBColor', red: 80, grain: 40, blue: 200 },
        },
      },
    })
    await read(doc, 'effect', null, rect)
    await read(doc, 'effectLayer', layer, rect)
  } catch (e) {
    log.edgeError = describe(e)
  } finally {
    await control.resumeHistory(token, false)
  }
  check(doc.layers.length === layers, 'Temporary fixture leaked')
}
function snapshot(doc) {
  return {
    width: doc.width,
    height: doc.height,
    mode: doc.mode,
    depth: doc.bitsPerChannel,
    profile: doc.colorProfileName,
    layers: Array.from(doc.layers, (l) => l.name),
    paths: Array.from(doc.pathItems, (p) => p.name),
    geometry: Array.from(doc.pathItems, (path) =>
      Array.from(path.subPathItems[0].pathPoints, (p) => [p.anchor, p.leftDirection, p.rightDirection])
    ),
  }
}
await execute(async (ctx) => {
  check(!app.documents.length, 'Refusing to run with open documents')
  check(photoshopVersions.includes(uxp.host.version) && uxp.host.uiLocale === 'zh_CN', 'Host needs calibration')
  let doc = await newDocument()
  log.reads = {}
  log.documentID = doc.id
  try {
    guard(doc)
    log.initial = snapshot(doc)
    check(
      doc.colorProfileName === profile &&
        doc.bitsPerChannel === C.BitsPerChannelType.EIGHT &&
        doc.mode === C.DocumentMode.RGB &&
        doc.width === 1024 &&
        doc.height === 1024,
      'Unexpected canvas'
    )
    log.steps.push('history')
    await flush()
    await historyChecks(doc, ctx.hostControl)
    await edges(doc, ctx.hostControl)
    log.steps.push('calibration')
    await flush()
    await calibration(doc)
    log.steps.push('brushes')
    await flush()
    await draw(doc)
    check(log.optionsRestored && log.toolBefore === log.toolAfter, 'Tool options changed')
    log.steps.push('persist')
    await flush()
    await read(doc, 'full')
    await read(doc, 'thumb', null, null, { width: 256 })
    log.saved = snapshot(doc)
    const file = await folder.createFile('A0.psd', { overwrite: false })
    await doc.saveAs.psd(file, { layers: true, embedColorProfile: true }, false)
    guard(doc)
    await doc.closeWithoutSaving()
    doc = null
    check(app.documents.length === 0, 'Document opened during test')
    const reopened = await app.open(file)
    doc = reopened
    guard(doc)
    log.reopenedID = doc.id
    log.reopened = snapshot(doc)
    await read(doc, 'reopened')
    const offset = Array.from(doc.layers).find((l) => l.name === 'A0 Offset 50%')
    check(offset, 'Offset layer missing')
    await read(doc, 'againHalf', offset, null, { width: 32 })
    await read(doc, 'againLocal', null, { left: 96, top: 400, right: 224, bottom: 480 }, { width: 64 })
    for (let i = 0; i < 4; i++) {
      const layer = Array.from(doc.layers).find((l) => l.name === log.cells[i].name)
      check(layer, 'Stroke layer missing')
      await read(doc, 'reopenedStroke' + i, layer)
    }
    check(JSON.stringify(log.saved) === JSON.stringify(log.reopened), 'PSD structure changed')
  } finally {
    if (doc && app.documents.length === 1 && app.activeDocument.id === doc.id) await doc.closeWithoutSaving()
    log.remaining = app.documents.length
  }
})
