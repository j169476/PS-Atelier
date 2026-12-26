// Fingerprints cover complete zh_CN tool options on each calibrated version
// currentToolOptions after sizing, including color, dynamics and overrides.
// No descriptor, preset name or script is supplied by an MCP client.
function brushController() {
  const { app, action, constants: C } = require('photoshop')
  const keys = ['hard-round', 'pressure-round']
  const names = ['硬边圆', '硬边圆压力大小']
  const { version, uiLocale } = require('uxp').host
  const profiles = {
    '25.9.0': [
      'ce4eeb77986d289244cd1ddd3ec35d62683b089540c96bb5922215b0225ff9e8daf808dcdf994d7b315cea979083a3a6c123450bb32155ae2c8df987ae189b26',
      'b6c237a8e78e87da8cafd13a0593a86b20bc88aa1d88de60baef3c3c3a8f722b0a5a74302014768120325e5668a90ac1e917aa54f59d31a792878039b4d188f7',
    ],
    '28.0.0': [
      '55f0e5324cc021570198e0bf518bf53dc56a07aafb9007d5e2d21005bdd8125cee2dad0ddaf8009be4d636c6b6b1ccee7569452c4c356b7961f52fb0f26f49db',
      '7381b815f0ab1634783605da8bf60c978f00be0c07da7320d88a9705e5efc8437f12a8899d4fb7a1e6c74750d8add2b87146689d42e78fdca2afae206ef7bde5',
    ],
  }
  const fingerprints =
    uiLocale === 'zh_CN' && Object.prototype.hasOwnProperty.call(profiles, version) ? profiles[version] : []
  const trial = [0, 0]
  let testedRevision
  function updateRevision(revision) {
    if (testedRevision !== revision) {
      testedRevision = revision
      trial.fill(0)
    }
  }
  const digest = (value) => {
    const ascii = JSON.stringify(value).replace(
      /[^\x20-\x7e]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
    )
    return hex(nacl.hash(Uint8Array.from(ascii, (c) => c.charCodeAt(0))))
  }
  async function command(desc) {
    const [r] = await action.batchPlay([{ ...desc, _options: { dialogOptions: 'silent' } }], {})
    if (!r || r._obj === 'error') throw Error('BRUSH_STATE')
    return r
  }
  const get = (key) =>
    command({
      _obj: 'get',
      _target: [{ _property: key }, { _ref: 'application', _enum: 'ordinal', _value: 'targetEnum' }],
    })
  async function snapshot() {
    const manager = (await get('presetManager')).presetManager.filter((p) => p._obj === 'brush')
    if (manager.length !== 1 || !Array.isArray(manager[0].name)) throw Error('BRUSH_STATE')
    const list = manager[0].name
    const counts = names.map((n) => list.filter((v) => v === n).length)
    const state = await get('tool')
    const active = state.tool?._enum === 'paintbrushTool'
    const hash = active ? digest(state.currentToolOptions) : null
    const current = fingerprints.indexOf(hash)
    const front = app.foregroundColor.rgb.hexValue,
      back = app.backgroundColor.rgb.hexValue
    const revision = digest([version, state.tool, hash, front, back, list])
    const canRestore = current >= 0 && counts[current] === 1 && front === '282828'
    return { current, revision, canRestore, counts }
  }
  async function assets() {
    const { revision, counts, canRestore } = await snapshot()
    updateRevision(revision)
    return { revision, counts, canRestore, trial: trial.slice() }
  }
  function requireMatch(s, op) {
    const i = keys.indexOf(op.preset)
    if (i < 0 || !s.counts[i]) throw Error('BRUSH_MISSING')
    if (s.counts[i] !== 1) throw Error('BRUSH_AMBIGUOUS')
    if (s.revision !== op.assetRevision) throw Error('STALE_ASSET')
    if (!s.canRestore) throw Error('BRUSH_STATE')
    return i
  }
  async function select(i) {
    await command({ _obj: 'select', _target: [{ _ref: 'brush', _name: names[i] }] })
    await command({
      _obj: 'set',
      _target: [{ _ref: 'brush', _enum: 'ordinal', _value: 'targetEnum' }],
      to: {
        _obj: 'computedBrush',
        diameter: { _unit: 'pixelsUnit', _value: 32 },
        hardness: { _unit: 'percentUnit', _value: 100 },
        spacing: { _unit: 'percentUnit', _value: 25 },
      },
    })
  }
  async function stroke(op, owned) {
    const prior = await snapshot(),
      i = requireMatch(prior, op)
    const foreground = app.foregroundColor,
      background = app.backgroundColor
    const fg = foreground.rgb.hexValue,
      bg = background.rgb.hexValue
    owned()
    try {
      await select(i)
      const selected = await snapshot()
      if (!selected.canRestore || selected.current !== i) throw Error('BRUSH_STATE')
      await owned().strokePath(C.ToolType.BRUSH, op.pressure)
    } finally {
      // Rollback of document history cannot restore application settings.
      // Never skip this check on cancellation or on a failed preset selection.
      try {
        try {
          await select(prior.current)
        } finally {
          if (app.foregroundColor.rgb.hexValue !== fg) app.foregroundColor = foreground
          if (app.backgroundColor.rgb.hexValue !== bg) app.backgroundColor = background
        }
        if ((await snapshot()).revision !== prior.revision) throw Error()
      } catch {
        throw Error('BRUSH_RESTORE')
      }
    }
  }
  function acceptTrial(op, values) {
    updateRevision(op.assetRevision)
    const ok = validTrial(op, values)
    if (ok) trial[keys.indexOf(op.preset)] |= op.pressure ? 2 : 1
    return ok
  }
  return {
    snapshot,
    assets,
    stroke,
    acceptTrial,
    preflight: async (op) => requireMatch(await snapshot(), op),
  }
}
