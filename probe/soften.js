// Fixed isolated PS copies only. Capture native event units, never raw actions.
const { app, core, imaging, action } = require('photoshop'),
  u = require('uxp')
const input = await u.storage.localFileSystem.getPluginFolder(),
  out = await u.storage.localFileSystem.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { status: 'running', phase: 'open', captures: [], host: u.host.version, events: [], passes: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (v) => {
  if (!v) throw Error('SOFTEN ' + log.phase)
}
const path = (x) => String(x).replace(/\\/g, '/')
const state = () =>
  JSON.stringify(
    Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0])
  )
const before = state(),
  old = Array.from(app.documents, (d) => d.id),
  prior = app.activeDocument?.id
const notify = (name, v) => {
  if (name === 'gaussianBlur') log.events.push([name, v?.radius?._unit, v?.radius?._value])
}
const names = ['gaussianBlur']
await publish()
try {
  check(photoshopVersions.includes(u.host.version))
  await action.addNotificationListener(names, notify)
  try {
    await core.executeAsModal(
      async (ctx) => {
        let d, f
        const own = () =>
          d &&
          !old.includes(d.id) &&
          d.id === app.activeDocument?.id &&
          app.documents.length === old.length + 1 &&
          path(d.path) === path(f.nativePath)
        function guard() {
          check(
            own() &&
              !ctx.isCancelled &&
              d.width === spec.width &&
              d.height === spec.height &&
              d.pathItems.length === spec.paths &&
              !d.selection.bounds &&
              d.mode === 'RGBColorMode' &&
              d.bitsPerChannel === 'bitDepth8' &&
              d.colorProfileName === 'sRGB IEC61966-2.1'
          )
        }
        async function open(entry) {
          check(state() === before)
          f = entry
          await app.open(f)
          d = app.activeDocument
          guard()
          check(d.saved)
        }
        async function close() {
          if (own()) {
            await d.closeWithoutSaving()
            d = null
          }
        }
        function target() {
          guard()
          const g = Array.from(d.layers).find((l) => l.id === spec.group && l.kind === 'group')
          check(g?.visible && !g.allLocked)
          const l = Array.from(g.layers).find((l) => l.id === spec.target.id)
          check(
            l &&
              l.name === spec.target.name &&
              l.kind === 'pixel' &&
              l.visible &&
              !l.allLocked &&
              !l.pixelsLocked &&
              !l.transparentPixelsLocked
          )
          return l
        }
        async function selectLayer(id) {
          guard()
          const [r] = await action.batchPlay(
            [
              {
                _obj: 'select',
                _target: [{ _ref: 'layer', _id: id }],
                makeVisible: false,
                _options: { dialogOptions: 'silent' },
              },
            ],
            {}
          )
          check(r && r._obj !== 'error' && d.activeLayers.length === 1 && d.activeLayers[0].id === id)
        }
        function descriptor(radius) {
          const l = target()
          return softenCommand(
            { layer: spec.target.id, radius },
            {
              host: u.host.version,
              active: d.activeLayers[0]?.id,
              count: d.activeLayers.length,
              safe: l.id === spec.target.id,
              selection: !!d.selection.bounds,
            }
          )
        }
        async function read() {
          guard()
          const { imageData: im } = await imaging.getPixels({
            documentID: d.id,
            sourceBounds: { left: 0, top: 0, right: spec.width, bottom: spec.height },
            componentSize: 8,
            colorSpace: 'RGB',
            colorProfile: 'sRGB IEC61966-2.1',
            applyAlpha: false,
          })
          try {
            check(im.width === spec.width && im.height === spec.height && [3, 4].includes(im.components))
            return new Uint8Array(await im.getData({ chunky: true }))
          } finally {
            im.dispose()
          }
        }
        const diff = (a, b) => {
          check(a.length === b.length)
          let n = 0
          for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
          return n
        }
        try {
          await open(await input.getEntry('source.psd'))
          const layer = target(),
            priorLayers = Array.from(d.activeLayers)
          check(Object.keys(spec.target.bounds).every((k) => spec.target.bounds[k] === layer.bounds[k]))
          check(priorLayers.length === 1)
          await selectLayer(layer.id)
          const initial = await read(),
            start = d.activeHistoryState
          async function restore() {
            log.phase = 'undo'
            d.activeHistoryState = start
            check(d.activeHistoryState.id === start.id && diff(initial, await read()) === 0)
            await selectLayer(target().id)
          }
          let result, previous
          for (const radius of [4.5, 1.5]) {
            log.phase = 'native'
            const command = descriptor(radius)
            await target().applyGaussianBlur(radius)
            const native = await read()
            const changed = diff(initial, native)
            check(
              changed > 0 && start.id !== d.activeHistoryState.id && (!previous || diff(native, previous) > 0)
            )
            previous = native
            await restore()
            log.phase = 'silent'
            descriptor(radius)
            const [r] = await action.batchPlay([command], {})
            check(r && r._obj !== 'error' && !(r.result < 0))
            result = await read()
            const end = d.activeHistoryState,
              delta = diff(result, native)
            log.passes.push({ radius, changed, delta })
            check(delta === 0 && end.id !== start.id)
            await restore()
            if (radius === 1.5) {
              log.phase = 'redo'
              d.activeHistoryState = end
              check(d.activeHistoryState.id === end.id && diff(await read(), result) === 0)
              log.redo = true
            }
            await publish()
          }
          await selectLayer(priorLayers[0].id)
          log.phase = 'save'
          guard()
          const dest = await out.createFile('sample.psd', { overwrite: false })
          await d.saveAs.psd(dest, { layers: true, embedColorProfile: true }, false)
          f = dest
          check(own() && d.saved)
          await close()
          log.phase = 'reopen'
          await open(dest)
          target()
          check(diff(result, await read()) === 0)
          log.reopened = true
        } finally {
          await close()
          log.originalsIntact = before === state() && prior === app.activeDocument?.id
        }
        check(log.originalsIntact)
        log.status = 'captured'
        log.phase = 'done'
      },
      { commandName: 'Atelier · Distance study' }
    )
  } finally {
    await action.removeNotificationListener(names, notify)
  }
} catch (e) {
  log.error = String(e)
  log.where = String(e.stack).slice(0, 150)
  log.status = 'failed'
}
await publish()
