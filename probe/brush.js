// Never available over MCP. Exercise a failed native stroke and two
// throwaway trials on a new A0 duplicate. No brush setting may leak.
const { app, core } = require('photoshop')
const u = require('uxp'),
  folder = await u.storage.localFileSystem.getDataFolder()
const report = await folder.createFile('report.json', { overwrite: false })
const log = { status: 'failed', steps: [] }
function check(ok, reason) {
  if (!ok) throw Error(reason)
}
const state = (d) =>
  JSON.stringify([
    d.id,
    d.activeHistoryState.id,
    d.saved,
    Array.from(d.layers, (l) => [l.id, l.name]),
    pathSnapshot(d),
  ])
try {
  const base = await brushes.assets()
  check(base.canRestore && base.counts.every((n) => n === 1), 'profile')
  const trials = spec.requests.map((id, i) => {
    const ops = [
      { op: 'layer.create', name: 'Trial ' + id, position: 'top' },
      {
        op: 'brush.stroke',
        target: 'created',
        preset: i ? 'pressure-round' : 'hard-round',
        pressure: !!i,
        keep: false,
        assetRevision: base.revision,
        curve: [
          [72, 342],
          [192, 48],
          [320, 472],
          [440, 182],
        ],
      },
    ]
    return { id, ops, plane: { ...preparePlane(ops, true, true), trial: true } }
  })
  await core.executeAsModal(
    async (ctx) => {
      const src = app.activeDocument
      check(
        photoshopVersions.includes(u.host.version) &&
          app.documents.length === 1 &&
          src.saved &&
          String(src.path).replace(/\\/g, '/') === spec.target &&
          src.layers.length === 18 &&
          src.pathItems.length === 4,
        'source'
      )
      const before = state(src)
      const d = await src.duplicate(spec.id, false)
      const live = () =>
        !ctx.isCancelled &&
        d.id !== src.id &&
        d.name === spec.id &&
        app.documents.length === 2 &&
        app.activeDocument.id === d.id
      check(live(), 'copy')
      try {
        const initial = state(d)
        let injected = false
        try {
          await brushes.stroke(trials[0].ops[1], () => {
            check(live(), 'active')
            return {
              strokePath() {
                injected = true
                throw Error('injected')
              },
            }
          })
        } catch (e) {
          check(e.message === 'injected', 'unexpected ' + String(e))
        }
        check(
          injected && (await brushes.assets()).revision === base.revision && state(d) === initial,
          'fault restoration'
        )
        log.steps.push('fault-restored')
        for (const { id, ops, plane } of trials) {
          check(live(), 'binding')
          const result = await performPaint(ctx, d, ops, plane, live, Date.now() + 60000, async () => {}, id)
          check(
            result.outcome === 'rolledBack' && plane.measured && brushes.acceptTrial(ops[1], plane.measured),
            'trial'
          )
          check(state(d) === initial && (await brushes.assets()).revision === base.revision, 'changed')
          log.steps.push({ trial: ops[1].preset, widths: plane.measured, restored: true })
        }
      } finally {
        if (
          d.id !== src.id &&
          app.activeDocument.id === d.id &&
          d.name === spec.id &&
          app.documents.length === 2
        )
          await d.closeWithoutSaving()
      }
      check(
        app.documents.length === 1 && src.id === app.activeDocument.id && before === state(src),
        'original'
      )
      check((await brushes.assets()).revision === base.revision, 'settings')
    },
    { commandName: 'PS Atelier · Brush QA' }
  )
  log.status = 'passed'
} catch (e) {
  log.error = String(e) + ' ' + String(e.stack).slice(0, 200)
}
await report.write(JSON.stringify(log, null, 2))
