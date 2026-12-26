const { app, core, action, imaging, constants: C } = require('photoshop'),
  u = require('uxp')
const out = await u.storage.localFileSystem.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { status: 'running', phase: 'catalogue', host: u.host.version, captures: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (v, code = 'HOST_UNVERIFIED') => {
  if (!v) {
    // executeAsModal can replace the exception message when unwinding.
    log.error = code
    throw Error(code)
  }
}
const run = async (desc) => {
  const [r] = await action.batchPlay([{ ...desc, _options: { dialogOptions: 'silent' } }], {})
  check(r && r._obj !== 'error', 'COMMAND_UNAVAILABLE')
  return r
}
const get = (k) =>
  run({
    _obj: 'get',
    _target: [{ _property: k }, { _ref: 'application', _enum: 'ordinal', _value: 'targetEnum' }],
  })
const state = () =>
  JSON.stringify([
    app.activeDocument?.id,
    Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]),
  ])
const setTool = (to) => run({ _obj: 'set', _target: [{ _ref: 'paintbrushTool' }], to })
const select = (name) => run({ _obj: 'select', _target: [{ _ref: 'brush', _name: name }] })
const controller = brushController()
async function settings(over) {
  const tool = await get('tool')
  check(tool.tool._enum === 'paintbrushTool', 'NOT_PAINT_TOOL')
  const original = tool.currentToolOptions,
    b = original.brush
  check(b && ['computedBrush', 'sampledBrush'].includes(b._obj), 'UNSUPPORTED_TIP')
  if (over.hardness !== undefined) check(b._obj === 'computedBrush' && b.hardness, 'UNSUPPORTED_HARDNESS')
  const to = JSON.parse(JSON.stringify(original))
  // Stock presets may carry very large diameters. Bound the reference swatch.
  for (const [key, v] of Object.entries(over)) {
    if (key === 'opacity' || key === 'flow') to[key] = v
    else {
      const prop = key === 'size' ? 'diameter' : key
      check(to.brush[prop]?._value !== undefined, 'UNSUPPORTED_SETTING')
      to.brush[prop]._value = v
    }
  }
  check(to.brush.diameter?._value > 0 && to.brush.diameter._value <= 48, 'SIZE_REQUIRED')
  if (Object.keys(over).length) await setTool(to)
  const result = (await get('tool')).currentToolOptions
  check(JSON.stringify(result) === JSON.stringify(to), 'SETTINGS_DRIFT')
  return {
    size: result.brush.diameter._value,
    opacity: result.opacity,
    flow: result.flow,
    angle: result.brush.angle?._value,
    hardness: result.brush.hardness?._value,
    tip: result.brush._obj,
  }
}
async function catalogue() {
  const tree = JSON.parse((await get('brush')).brush).brushes
  const list = (await get('presetManager')).presetManager.find((m) => m._obj === 'brush').name
  const items = [],
    counts = new Map()
  for (const n of list) counts.set(n, (counts.get(n) || 0) + 1)
  function walk(nodes, group = []) {
    check(group.length <= 20 && Array.isArray(nodes))
    for (const n of nodes) {
      check(typeof n.name === 'string')
      if (n.children) walk(n.children, [...group, n.name])
      else items.push({ group: group.join('/') || 'Root', name: n.name, unique: counts.get(n.name) === 1 })
    }
  }
  walk(tree)
  check(items.length <= 20000)
  const digest = JSON.stringify([u.host.version, items, list]).replace(
    /[^\x20-\x7e]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )
  log.revision = hex(nacl.hash(Uint8Array.from(digest, (c) => c.charCodeAt(0)))).slice(0, 64)
  return items
}
async function brushState() {
  const start = await controller.snapshot()
  check(start.canRestore, 'BRUSH_STATE')
  const original = (await get('tool')).currentToolOptions
  const fg = app.foregroundColor,
    bg = app.backgroundColor
  const f = fg.rgb.hexValue,
    g = bg.rgb.hexValue
  return { start, original, fg, bg, f, g }
}
async function restoreBrush({ start, original, fg, bg, f, g }) {
  log.phaseBeforeRestore = log.phase
  log.phase = 'restore'
  log.restored = false
  try {
    const now = await get('tool')
    if (now.tool._enum !== 'paintbrushTool')
      await run({ _obj: 'select', _target: [{ _ref: 'paintbrushTool' }] })
    await select(['硬边圆', '硬边圆压力大小'][start.current])
    await setTool(original)
    if (app.foregroundColor.rgb.hexValue !== f) app.foregroundColor = fg
    if (app.backgroundColor.rgb.hexValue !== g) app.backgroundColor = bg
    log.restored = (await controller.snapshot()).revision === start.revision
  } catch {
    throw Error('BRUSH_RESTORE')
  }
  check(log.restored, 'BRUSH_RESTORE')
}
