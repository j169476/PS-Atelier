const presets = ['硬边圆', '硬边圆压力大小']
// Compare the restorable zh_CN pressure round options for this build.
// Diameter is restored explicitly. This probe never sets foreground color.
// A host returning the properties in a different order must be calibrated first.
function compatible(options) {
  const copy = JSON.parse(JSON.stringify(options))
  delete copy.foregroundColor
  delete copy.brush.diameter
  let checksum = 0
  for (const c of JSON.stringify(copy)) checksum = (checksum * 31 + c.charCodeAt(0)) >>> 0
  return checksum === { '25.9.0': 1851853063, '28.0.0': 3487111338 }[uxp.host.version]
}
const brushOptions = async () => (await property('tool')).currentToolOptions
const setBrush = (name) => command({ _obj: 'select', _target: [{ _ref: 'brush', _name: name }] })
const sizeBrush = (diameter) =>
  command({
    _obj: 'set',
    _target: [{ _ref: 'brush', _enum: 'ordinal', _value: 'targetEnum' }],
    to: {
      _obj: 'computedBrush',
      diameter: { _unit: 'pixelsUnit', _value: diameter },
      hardness: { _unit: 'percentUnit', _value: 100 },
      spacing: { _unit: 'percentUnit', _value: 25 },
    },
  })
function makeCurve(x, y) {
  // One cubic per cell. All four curves differ only by translation.
  return [
    [72, 342],
    [192, 48],
    [320, 472],
    [440, 182],
  ].map((p) => [p[0] + x, p[1] + y])
}
function subpath(points) {
  const spi = new app.SubPathInfo()
  spi.closed = false
  spi.operation = C.ShapeOperation.SHAPEXOR
  spi.entireSubPath = [0, 3].map((i) => {
    const p = new app.PathPointInfo()
    p.kind = C.PointKind.CORNERPOINT
    p.anchor = points[i]
    // On 25.9 the outgoing handle is leftDirection, incoming is rightDirection.
    p.leftDirection = points[i === 0 ? 1 : 3]
    p.rightDirection = points[i === 0 ? 0 : 2]
    return p
  })
  return spi
}
async function draw(doc) {
  const names = (await property('presetManager')).presetManager.find((x) => x._obj === 'brush').name
  for (const preset of presets)
    check(names.filter((n) => n === preset).length === 1, 'Missing or ambiguous ' + preset)
  const original = (await property('tool')).tool._enum
  log.toolBefore = original
  const cells = (log.cells = [])
  let before
  try {
    await selectTool('paintbrushTool')
    before = await brushOptions()
    log.before = before
    check(
      before.brush._obj === 'computedBrush' &&
        before.brush.hardness._value === 100 &&
        before.brush.roundness._value === 100 &&
        before.brush.spacing._value === 25 &&
        before.$szVr &&
        before.$szVr.$bVTy === 2 &&
        before.useTipDynamics &&
        compatible(before),
      'Only calibrated pressure round brush can be restored on this host'
    )
    await flush()
    for (let i = 0; i < 4; i++) {
      const preset = presets[Math.floor(i / 2)],
        pressure = !!(i % 2)
      const name = 'A0-' + (i + 1) + ' ' + preset + (pressure ? ' ON' : ' OFF')
      const curve = makeCurve(pressure ? 512 : 0, i >= 2 ? 512 : 0)
      const cell = { name, curve, pressure, preset }
      cells.push(cell)
      await setBrush(preset)
      await sizeBrush(32)
      const settings = await brushOptions()
      cell.settings = settings
      check(
        settings.brush.diameter._value === 32 &&
          settings.brush.hardness._value === 100 &&
          settings.useTipDynamics === i >= 2,
        'Unexpected brush dynamics or dimensions'
      )
      const layer = await doc.createLayer({ name })
      cell.layer = layer.id
      const added = doc.pathItems.add(name, [subpath(curve)])
      cell.addResult = typeof added.strokePath
      cell.paths = Array.from(doc.pathItems, (p) => p.name)
      const path = doc.pathItems.getByName(name)
      cell.path = path.name
      cell.points = Array.from(path.subPathItems[0].pathPoints, (p) => [
        p.anchor,
        p.leftDirection,
        p.rightDirection,
      ])
      guard(doc, layer)
      check(path.name === name, 'Wrong path')
      await path.strokePath(C.ToolType.BRUSH, pressure)
      guard(doc, layer)
      await read(doc, 'stroke' + i, layer)
      await flush()
    }
  } finally {
    try {
      if (before && cells.length) {
        await setBrush(presets[1])
        await sizeBrush(before.brush.diameter._value)
        log.after = await brushOptions()
        log.optionsRestored = JSON.stringify(before) === JSON.stringify(log.after)
      }
    } finally {
      await selectTool(original)
      log.toolAfter = (await property('tool')).tool._enum
    }
  }
}
