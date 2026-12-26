// Only bundle copies. Run once per unique developer plugin.
const { app, core, imaging } = require('photoshop'),
  u = require('uxp')
const input = await u.storage.localFileSystem.getPluginFolder(),
  out = await u.storage.localFileSystem.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { phase: 'open', status: 'running', captures: [], host: u.host.version }
const publish = () => report.write(JSON.stringify(log))
const check = (ok) => {
  if (!ok) throw Error('RESUME ' + log.phase)
}
const state = () =>
  JSON.stringify(
    Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0])
  )
const path = (x) => String(x).replace(/\\/g, '/')
const old = state(),
  prior = app.activeDocument?.id,
  ids = Array.from(app.documents, (d) => d.id)
await publish()
try {
  check(photoshopVersions.includes(u.host.version))
  const patches = []
  for (let i = 0; i < spec.changes.length; i++)
    patches.push(
      new Uint8Array(await (await input.getEntry(i + '.rgba')).read({ format: u.storage.formats.binary }))
    )
  await core.executeAsModal(
    async (ctx) => {
      let doc, file
      const ours = () =>
        doc &&
        app.activeDocument?.id === doc.id &&
        !ids.includes(doc.id) &&
        app.documents.length === ids.length + 1
      function guard() {
        check(
          ours() &&
            !ctx.isCancelled &&
            doc.width === spec.width &&
            doc.height === spec.height &&
            doc.pathItems.length === spec.paths &&
            !doc.selection.bounds &&
            doc.mode === 'RGBColorMode' &&
            doc.bitsPerChannel === 'bitDepth8' &&
            doc.colorProfileName === 'sRGB IEC61966-2.1'
        )
      }
      function get(item, bounds) {
        const matches = Array.from(doc.layers)
          .flatMap((g) => (g.kind === 'group' ? Array.from(g.layers) : []))
          .filter((l) => l.id === item.id && l.name === item.name)
        check(matches.length === 1)
        const l = matches[0]
        check(
          l.kind === 'pixel' &&
            l.visible &&
            !l.allLocked &&
            !l.pixelsLocked &&
            Object.keys(bounds).every((k) => bounds[k] === l.bounds[k])
        )
        return l
      }
      async function open(entry, final) {
        check(old === state())
        file = entry
        await app.open(file)
        doc = app.activeDocument
        guard()
        check(doc.saved && path(doc.path) === path(file.nativePath))
        get(spec.mark, spec.mark.bounds)
        for (const c of spec.changes) get(c.before, final ? c.bounds : c.before.bounds)
      }
      async function close() {
        if (ours() && doc.saved && path(doc.path) === path(file.nativePath)) {
          await doc.closeWithoutSaving()
          doc = null
        }
      }
      async function rgb() {
        guard()
        const { imageData: im } = await imaging.getPixels({
          documentID: doc.id,
          sourceBounds: { left: 0, top: 0, right: spec.width, bottom: spec.height },
          componentSize: 8,
          colorSpace: 'RGB',
          colorProfile: 'sRGB IEC61966-2.1',
          applyAlpha: false,
        })
        try {
          check(im.width === spec.width && im.height === spec.height)
          return new Uint8Array(await im.getData({ chunky: true }))
        } finally {
          im.dispose()
        }
      }
      function equal(a, b) {
        if (a.length !== b.length) return false
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
        return true
      }
      try {
        await open(await input.getEntry('source.psd'), false)
        if (spec.expression)
          for (const [k, id] of spec.expression.entries()) {
            const group = Array.from(doc.layers).find((g) => g.id === id)
            check(group.kind === 'group' && group.visible === (k === 0))
            group.visible = k === 1
          }
        const a = await rgb(),
          start = doc.activeHistoryState
        log.phase = 'edit'
        const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: 'Atelier · Resume' })
        check(token != null && token !== 4294967295)
        let ok = false
        try {
          for (let i = 0; i < patches.length; i++) {
            const c = spec.changes[i]
            guard()
            await liveWrite(doc, get(c.before, c.before.bounds), c.bounds, patches[i], guard)
          }

          guard()
          ok = true
        } finally {
          await ctx.hostControl.resumeHistory(token, ok)
        }
        guard()
        const b = await rgb(),
          end = doc.activeHistoryState
        check(end.id !== start.id && !equal(a, b))
        log.phase = 'undo'
        doc.activeHistoryState = start
        log.history = [start.id, end.id, doc.activeHistoryState.id]
        const restored = await rgb()
        log.different = restored.findIndex((n, i) => n !== a[i])
        if (doc.activeHistoryState.id !== start.id || !equal(a, restored))
          throw Error('UNDO ' + log.history + ' pixel ' + log.different)
        log.undo = true
        log.phase = 'redo'
        doc.activeHistoryState = end
        check(doc.activeHistoryState.id === end.id && equal(b, await rgb()))
        log.redo = true
        log.phase = 'save'
        const result = await out.createFile('sample.psd', { overwrite: false })
        await doc.saveAs.psd(result, { layers: true, embedColorProfile: true }, false)
        file = result
        guard()
        await close()
        log.phase = 'reopen'
        await open(result, true)
        check(equal(b, await rgb()))
        log.reopened = true
      } finally {
        await close()
        log.originalsIntact = old === state() && prior === app.activeDocument?.id
      }
      check(log.originalsIntact)
      log.phase = 'done'
      log.status = 'captured'
    },
    { commandName: 'Atelier · Verify resume' }
  )
} catch (e) {
  log.error = String(e)
  log.where = String(e.stack).slice(0, 200)
  log.status = 'failed'
}
await publish()
