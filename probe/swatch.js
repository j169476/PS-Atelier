// Standalone, permissionless UXP fixture. No MCP input is evaluated as a descriptor.
const W = 256,
  H = 96
function path() {
  const s = new app.SubPathInfo()
  s.closed = false
  s.operation = C.ShapeOperation.SHAPEXOR
  s.entireSubPath = [
    [
      [28, 67],
      [85, 0],
    ],
    [
      [228, 30],
      [166, 96],
    ],
  ].map(([anchor, handle], i) => {
    const p = new app.PathPointInfo()
    p.kind = C.PointKind.CORNERPOINT
    p.anchor = anchor
    p.leftDirection = i ? anchor : handle
    p.rightDirection = i ? handle : anchor
    return p
  })
  return s
}
async function read(doc) {
  const data = await imaging.getPixels({
    documentID: doc.id,
    sourceBounds: { left: 0, top: 0, right: W, bottom: H },
    componentSize: 8,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1',
    applyAlpha: false,
  })
  try {
    const im = data.imageData
    check(im.width === W && im.height === H && [3, 4].includes(im.components))
    const raw = await im.getData({ chunky: true })
    const rgb = new Uint8Array(W * H * 3)
    for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = raw[i * im.components + c]
    return rgb
  } finally {
    data.imageData.dispose()
  }
}
async function swatch(ctx, items) {
  const old = Array.from(app.documents, (d) => d.id)
  const saved = await brushState()
  const { fg, bg, f, g } = saved
  log.phase = 'scratch'
  const name = 'Atelier-M17-' + Date.now()
  await app.documents.add({
    name,
    width: W,
    height: H,
    resolution: 72,
    mode: C.NewDocumentMode.RGB,
    fill: C.DocumentFill.WHITE,
    depth: 8,
    profile: 'sRGB IEC61966-2.1',
  })
  const d = app.activeDocument
  const owns = () =>
    app.activeDocument?.id === d.id &&
    !old.includes(d.id) &&
    d.name === name &&
    app.documents.length === old.length + 1
  const guard = () => check(owns() && !ctx.isCancelled, 'CANCELLED')
  try {
    guard()
    d.pathItems.add('Test', [path()])
    const curve = d.pathItems.getByName('Test')
    for (const [i, item] of items.entries()) {
      guard()
      const layer = await d.createLayer({ name: 'Sample-' + i })
      const pin = () => {
        guard()
        check(d.activeLayers[0]?.id === layer.id)
      }
      pin()
      log.phase = 'select'
      const row = { name: 'cell-' + i, preset: item.name, group: item.group }
      try {
        if (!spec.experiment) {
          await select(item.name)
          pin()
          log.phase = 'settings'
          row.effective = await settings(spec.over)
          if (app.foregroundColor.rgb.hexValue !== f) app.foregroundColor = fg
        } else {
          await run({ _obj: 'select', _target: [{ _ref: spec.experiment }] })
          check((await get('tool')).tool._enum === spec.experiment, 'NOT_EXPERIMENT_TOOL')
          const pixels = new Uint8Array(W * H * 4).fill(255)
          for (let j = 0; j < W * H; j++) {
            const dark = j % W < 128
            pixels[4 * j] = dark ? 36 : 249
            pixels[4 * j + 1] = dark ? 61 : 167
            pixels[4 * j + 2] = dark ? 112 : 123
          }
          await liveWrite(d, layer, { left: 0, top: 0, right: W, bottom: H }, pixels, pin)
        }
        pin()
        if (app.backgroundColor.rgb.hexValue !== g) app.backgroundColor = bg
        check(app.foregroundColor.rgb.hexValue === f && app.backgroundColor.rgb.hexValue === g, 'COLOR_DRIFT')
        const base = await read(d)
        log.phase = 'stroke'
        pin()
        await curve.strokePath(spec.experiment || C.ToolType.BRUSH, !!spec.pressure)
        pin()
        const rgb = await read(d)
        let diff = 0
        for (let j = 0; j < rgb.length; j++) if (base[j] !== rgb[j]) diff++
        check(diff > 0, 'NO_MARK')
        row.channels = diff
        const file = await out.createFile(row.name + '.bin', { overwrite: false })
        await file.write(rgb.buffer, { format: u.storage.formats.binary })
        log.captures.push(row)
      } finally {
        await restoreBrush(saved)
      }
      pin()
      layer.visible = false
    }
  } finally {
    if (owns()) await d.closeWithoutSaving()
  }
}
await publish()
try {
  await core.executeAsModal(
    async (ctx) => {
      const prior = state()
      try {
        check(photoshopVersions.includes(u.host.version), 'HOST_VERSION')
        const items = await catalogue()
        log.ready = (await controller.snapshot()).canRestore
        if (!spec.indices) log.items = items
        else {
          check(spec.revision === log.revision, 'STALE_ASSET')
          check(
            spec.indices.length > 0 &&
              spec.indices.length <= 8 &&
              spec.indices.every((i) => Number.isInteger(i) && items[i]?.unique),
            'BRUSH_AMBIGUOUS'
          )
          await swatch(
            ctx,
            spec.indices.map((i) => items[i])
          )
        }
      } finally {
        log.originalsIntact = state() === prior
      }
      check(log.originalsIntact)
      log.phase = 'done'
      log.status = 'captured'
    },
    { commandName: 'Atelier · M17' }
  )
} catch (e) {
  log.status = 'failed'
  log.error = log.error || (/^[A-Z_]+$/.test(e.message) ? e.message : 'HOST_UNVERIFIED')
}
await publish()
