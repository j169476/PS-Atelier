// Independent native history, lookup and readback tests on a disposable tab.
const { app, core } = require('photoshop')
const u = require('uxp')
const folder = await u.storage.localFileSystem.getDataFolder()
const file = await folder.createFile('report.json', { overwrite: false })
const report = { status: 'running', host: u.host.version, steps: [] }
const check = (ok, detail) => {
  if (!ok) throw Error(detail)
}
const norm = (p) => String(p).replace(/\\/g, '/')
const state = (d) =>
  JSON.stringify([
    d.id,
    d.activeHistoryState.id,
    d.saved,
    Array.from(d.layers, (l) => [l.id, l.name]),
    pathSnapshot(d),
  ])
const shape = (d) => JSON.stringify(pathSnapshot(d).map(({ id, ...s }) => s))
const batches = spec.batches.map((b) => ({ ...b, plane: preparePlane(b.operations, true) }))
const spline = geometry.transform([spec.openCurve]).parts
try {
  await core.executeAsModal(
    async (ctx) => {
      const src = app.activeDocument
      check(
        photoshopVersions.includes(report.host) &&
          app.documents.length === 1 &&
          src.saved &&
          norm(src.path) === spec.target &&
          src.layers.length === 18 &&
          src.pathItems.length === 4,
        'source'
      )
      const baseline = state(src)
      const name = spec.id
      const d = await src.duplicate(name, false)
      check(
        d.id !== src.id && d.name === name && app.documents.length === 2 && app.activeDocument.id === d.id,
        'duplicate'
      )
      const guard = () =>
        check(
          !ctx.isCancelled && app.activeDocument.id === d.id && d.name === name && d.id !== src.id,
          'binding'
        )
      const initial = state(d)
      const protectedPaths = pathSnapshot(d)
      try {
        guard()
        const token = await ctx.hostControl.suspendHistory({
          documentID: d.id,
          name: 'Atelier path rollback',
        })
        check(token != null && token !== 4294967295, 'history')
        try {
          const open = usePaths(d, guard)
          await open.draw('T18 open', spline, true)
          check(d.pathItems.length === 5, 'open')
          report.steps.push('open-curve')
          const collision = usePaths(d, guard)
          let refused = false
          try {
            await collision.draw('T18 open', spline, false)
          } catch (e) {
            refused = e.message === 'PROTECTED'
          }
          check(refused && d.pathItems.length === 5, 'name collision')
          const temporary = usePaths(d, guard)
          await temporary.draw('T18 open temporary', spline, false)
          open.unchanged(true)
          report.steps.push('collision', 'temporary')
        } finally {
          await ctx.hostControl.resumeHistory(token, false)
        }
        check(state(d) === initial, 'rollback')
        report.steps.push('rollback')
        report.batches = []
        for (const { plane, requestId, operations } of batches) {
          guard()
          const proof = await performPaint(
            ctx,
            d,
            operations,
            plane,
            () => true,
            Date.now() + 60000,
            async () => {},
            requestId
          )
          report.batches.push(proof)
          check(proof.outcome === 'committed' && d.pathItems.length === 5, 'native fill')
          const paths = pathSnapshot(d)
          check(
            JSON.stringify(paths.filter((p) => protectedPaths.some((o) => o.id === p.id))) ===
              JSON.stringify(protectedPaths),
            'old paths'
          )
        }
        guard()
        const target = await folder.createFile('paths.psd', { overwrite: false })
        report.geometry = JSON.parse(shape(d)).find((p) => p.name === 'Atelier ' + batches[0].requestId)
        await d.saveAs.psd(target, { layers: true, embedColorProfile: true }, true)
        guard()
        const expected = shape(d)
        const copy = await app.open(target)
        check(
          copy.id !== src.id &&
            copy.id !== d.id &&
            copy.saved &&
            app.activeDocument.id === copy.id &&
            norm(copy.path) === norm(target.nativePath),
          'open'
        )
        const version = copy.activeHistoryState.id
        try {
          report.reopened = JSON.parse(shape(copy)).find((p) => p.name === 'Atelier ' + batches[0].requestId)
          check(copy.layers.length === 20 && shape(copy) === expected, 'geometry changed')
          report.steps.push('reopened')
        } finally {
          check(
            copy.saved &&
              app.activeDocument.id === copy.id &&
              copy.activeHistoryState.id === version &&
              norm(copy.path) === norm(target.nativePath),
            'close'
          )
          await copy.closeWithoutSaving()
          if (app.activeDocument.id === src.id) app.activeDocument = d
        }
      } finally {
        // Never close the original or any unrelated or pre-existing tab.
        if (
          app.activeDocument.id === d.id &&
          d.id !== src.id &&
          d.name === name &&
          app.documents.length === 2
        )
          await d.closeWithoutSaving()
      }
      check(
        app.documents.length === 1 && app.activeDocument.id === src.id && state(src) === baseline,
        'original'
      )
      report.status = 'passed'
    },
    { commandName: 'PS Atelier · Path QA' }
  )
} catch (e) {
  report.status = 'failed'
  report.error = String(e) + ' ' + String(e.stack).slice(0, 450)
}
await file.write(JSON.stringify(report, null, 2))
