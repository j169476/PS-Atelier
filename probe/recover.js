// Rehearse independent copies. Record only approved tab identities by slot.
const { app, core } = require('photoshop'),
  u = require('uxp')
const input = await u.storage.localFileSystem.getPluginFolder(),
  out = await u.storage.localFileSystem.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { status: 'running', phase: 'open', host: u.host.version, captures: [], checks: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (v) => {
  if (!v) throw Error('RECOVERY ' + log.phase)
}
const state = () =>
  JSON.stringify(
    Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0])
  )
const path = (x) => String(x).replace(/\\/g, '/')
await publish()
try {
  await core.executeAsModal(
    async (ctx) => {
      const before = state(),
        old = Array.from(app.documents, (d) => d.id),
        prior = app.activeDocument?.id
      log.slots = Array.from(app.documents, (d) => ({
        slot: spec.allowed.indexOf(path(d.path)),
        saved: d.saved,
      }))
      for (const [i, entry] of spec.docs.entries()) {
        check(state() === before && photoshopVersions.includes(u.host.version))
        const f = await input.getEntry('case-' + i + '.psd')
        await app.open(f)
        const d = app.activeDocument
        const owns = () =>
          d.id === app.activeDocument.id &&
          !old.includes(d.id) &&
          app.documents.length === old.length + 1 &&
          path(d.path) === path(f.nativePath)
        check(owns())
        try {
          const tree = (ls) =>
            Array.from(ls, (l) =>
              l.kind === 'group' ? { name: l.name, children: tree(l.layers) } : { name: l.name }
            )
          const shape = JSON.stringify(tree(d.layers)),
            start = d.activeHistoryState.id
          check(
            d.width === entry.width &&
              d.height === entry.height &&
              d.pathItems.length === entry.paths &&
              shape === JSON.stringify(entry.tree) &&
              d.colorProfileName === 'sRGB IEC61966-2.1' &&
              d.saved
          )
          log.phase = 'test-write'
          const token = await ctx.hostControl.suspendHistory({ documentID: d.id, name: 'Atelier · Recovery' })
          check(token != null && token !== 4294967295)
          try {
            const l = await d.createLayer({ name: 'Recovered copy' })
            const guard = () => check(owns() && !ctx.isCancelled && d.activeLayers[0].id === l.id)
            await liveWrite(
              d,
              l,
              { left: 10, top: 10, right: 18, bottom: 18 },
              new Uint8Array(256).fill(255),
              guard
            )
            check(l.bounds.left === 10 && l.bounds.bottom === 18)
          } finally {
            await ctx.hostControl.resumeHistory(token, false)
          }
          log.phase = 'rollback'
          check(owns() && d.activeHistoryState.id === start && shape === JSON.stringify(tree(d.layers)))
          log.checks.push({ width: d.width, height: d.height, paths: d.pathItems.length, restored: true })
        } finally {
          if (owns() && d.saved) await d.closeWithoutSaving()
        }
      }
      log.originalsIntact = before === state() && prior === app.activeDocument?.id
      check(log.originalsIntact)
      log.status = 'captured'
      log.phase = 'done'
    },
    { commandName: 'Atelier · Recovery' }
  )
} catch (e) {
  log.error = String(e)
  log.status = 'failed'
}
await publish()
