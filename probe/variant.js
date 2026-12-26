// Fixed QA fixture. No document or path supplied by the user at runtime.
// Open only the bundle copy, edit one layer, then reopen the result.
const { app, core } = require('photoshop'),
  u = require('uxp')
const fs = u.storage.localFileSystem,
  input = await fs.getPluginFolder(),
  out = await fs.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { status: 'running', phase: 'start', mode: 'variant', host: u.host.version, captures: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (ok) => {
  if (!ok) throw Error('VARIANT_GUARD ' + log.phase)
}
const docs = () => Array.from(app.documents)
const state = (list) =>
  JSON.stringify(list.map((d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0]))
const pathOf = (file) => String(file).replace(/\\/g, '/')
await publish()
try {
  check(photoshopVersions.includes(log.host))
  const data = new Uint8Array(
    await (await input.getEntry('patch.rgba')).read({ format: u.storage.formats.binary })
  )
  const { target, mark, width, height, paths } = spec
  const b = target.bounds
  check(data.length === 4 * (b.right - b.left) * (b.bottom - b.top))
  await core.executeAsModal(
    async (ctx) => {
      const original = app.activeDocument?.id,
        initial = state(docs()),
        ids = docs().map((d) => d.id)
      let doc, entry
      const owns = () =>
        doc && !ids.includes(doc.id) && docs().length === ids.length + 1 && app.activeDocument?.id === doc.id
      function guard() {
        check(
          owns() &&
            !ctx.isCancelled &&
            doc.width === width &&
            doc.height === height &&
            !doc.selection.bounds &&
            doc.pathItems.length === paths &&
            doc.mode === 'RGBColorMode' &&
            doc.bitsPerChannel === 'bitDepth8' &&
            doc.colorProfileName === 'sRGB IEC61966-2.1'
        )
      }
      async function open(file) {
        entry = file
        check(initial === state(docs()))
        await app.open(file)
        doc = app.activeDocument
        guard()
        check(doc.saved && pathOf(doc.path) === pathOf(entry.nativePath))
        const list = Array.from(doc.layers).flatMap((l) => (l.kind === 'group' ? Array.from(l.layers) : [l]))
        const get = (info) => {
          const matches = list.filter((l) => l.id === info.id && l.name === info.name)
          check(matches.length === 1)
          const layer = matches[0]
          check(
            layer.visible &&
              layer.kind === 'pixel' &&
              Object.keys(info.bounds).every((k) => layer.bounds[k] === info.bounds[k])
          )
          return layer
        }
        get(mark)
        return get(target)
      }
      async function close() {
        if (owns() && doc.saved && pathOf(doc.path) === pathOf(entry.nativePath)) {
          await doc.closeWithoutSaving()
          doc = null
        }
      }
      try {
        log.phase = 'open-hand'
        const layer = await open(await input.getEntry('hand.psd'))
        check(!layer.allLocked && !layer.pixelsLocked)
        log.phase = 'replace'
        const token = await ctx.hostControl.suspendHistory({
          documentID: doc.id,
          name: 'Atelier · Accessory',
        })
        check(token != null && token !== 4294967295)
        let commit = false
        try {
          await liveWrite(doc, layer, b, data, guard)
          guard()
          commit = true
        } finally {
          await ctx.hostControl.resumeHistory(token, commit)
        }
        guard()
        log.phase = 'save'
        const result = await out.createFile('sample.psd', { overwrite: false })
        await doc.saveAs.psd(result, { layers: true, embedColorProfile: true }, false)
        entry = result
        guard()
        await close()
        log.phase = 'reopen'
        await open(result)
        log.reopened = true
      } finally {
        await close()
        log.originalsIntact = initial === state(docs()) && app.activeDocument?.id === original
      }
      check(log.originalsIntact)
      log.phase = 'done'
      log.status = 'captured'
    },
    { commandName: 'Atelier · Variant test' }
  )
} catch (e) {
  log.status = 'failed'
  log.error = String(e)
  log.where = String(e.stack).slice(0, 200)
}
await publish()
