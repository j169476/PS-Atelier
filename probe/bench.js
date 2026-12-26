// Q12 on an isolated copy of an actual grouped study.
const { app, core, imaging } = require('photoshop'),
  u = require('uxp')
const input = await u.storage.localFileSystem.getPluginFolder(),
  out = await u.storage.localFileSystem.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = {
  status: 'running',
  phase: 'open',
  captures: [],
  host: u.host.version,
  writes: { 10: [], 100: [], 500: [] },
  reads: { local: [], thumb: [], full: [] },
  batches: 0,
}
const publish = () => report.write(JSON.stringify(log))
const check = (ok) => {
  if (!ok) throw Error('BENCH ' + log.phase)
}
await publish()
try {
  const entry = await input.getEntry('source.psd')
  const state = () =>
    JSON.stringify(
      Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0])
    )
  const before = state(),
    old = Array.from(app.documents, (d) => d.id),
    prior = app.activeDocument?.id
  const path = (x) => String(x).replace(/\\/g, '/')
  await core.executeAsModal(
    async (ctx) => {
      check(photoshopVersions.includes(u.host.version) && before === state())
      await app.open(entry)
      const d = app.activeDocument,
        { width, height } = spec
      const own = () =>
        !old.includes(d.id) &&
        d.id === app.activeDocument?.id &&
        app.documents.length === old.length + 1 &&
        path(d.path) === path(entry.nativePath)
      const guard = () =>
        check(
          own() &&
            !ctx.isCancelled &&
            d.width === width &&
            d.height === height &&
            d.pathItems.length === spec.paths &&
            !d.selection.bounds
        )
      guard()
      const flat = () =>
        Array.from(d.layers).flatMap((g) => (g.kind === 'group' ? Array.from(g.layers, (l) => l.id) : [g.id]))
      const original = flat()
      log.layers = original.length
      const n = d.layers.length,
        first = d.activeHistoryState.id
      const token = await ctx.hostControl.suspendHistory({ documentID: d.id, name: 'Atelier · Tile stress' })
      check(token != null && token !== 4294967295)
      try {
        const l = await d.createLayer({ name: 'Temporary tile' })
        const x = width - 288,
          y = height - 320
        let tile
        log.phase = 'batches'
        for (let i = -3; i < 100; i++) {
          guard()
          const count = [10, 100, 500][(i + 3) % 3]
          const t = Date.now()
          tile = fx.workload(count, i + 3, x, y)
          const rgba = new Uint8Array(256 * 256 * 4)
          for (let j = 0, k = 0; j < rgba.length; j += 4, k += 3) {
            rgba[j] = tile.data[k]
            rgba[j + 1] = tile.data[k + 1]
            rgba[j + 2] = tile.data[k + 2]
            rgba[j + 3] = 255
          }
          await liveWrite(d, l, tile.b, rgba, guard)
          if (i >= 0) {
            log.writes[count].push(Date.now() - t)
            log.batches++
          }
        }
        log.phase = 'reads'
        await publish()
        for (let i = -2; i < 30; i++)
          for (const kind of ['local', 'thumb', 'full']) {
            guard()
            const crop = kind === 'local',
              thumb = kind === 'thumb'
            const t = Date.now()
            const { imageData: im } = await imaging.getPixels({
              documentID: d.id,
              sourceBounds: crop ? tile.b : fx.rect(0, 0, width, height),
              ...(thumb ? { targetSize: { width: 256 } } : {}),
              componentSize: 8,
              colorSpace: 'RGB',
              colorProfile: fx.srgb,
              applyAlpha: false,
            })
            try {
              const data = new Uint8Array(await im.getData({ chunky: true }))
              const ms = Date.now() - t
              check(
                im.width === (crop || thumb ? 256 : width) &&
                  im.height === (crop ? 256 : thumb ? Math.round((256 * height) / width) : height) &&
                  [3, 4].includes(im.components)
              )
              if (!thumb)
                for (let j = 0; j < 256; j += 7)
                  for (let k = 0; k < 256; k += 7)
                    for (let c = 0; c < 3; c++) {
                      const offset = ((crop ? 0 : y * width + x) + j * im.width + k) * im.components + c
                      check(data[offset] === tile.data[(j * 256 + k) * 3 + c])
                    }
              if (i >= 0) log.reads[kind].push({ ms, bytes: data.length })
            } finally {
              im.dispose()
            }
          }
        log.phase = 'shape'
        const after = flat()
        check(
          after.length === original.length + 1 &&
            after.includes(l.id) &&
            JSON.stringify(after.filter((id) => id !== l.id)) === JSON.stringify(original)
        )
      } finally {
        await ctx.hostControl.resumeHistory(token, false)
      }
      guard()
      log.phase = 'rollback'
      check(
        d.layers.length === n &&
          d.activeHistoryState.id === first &&
          own() &&
          JSON.stringify(flat()) === JSON.stringify(original)
      )
      log.rolledBack = true
      await d.closeWithoutSaving()
      log.originalsIntact = before === state() && prior === app.activeDocument?.id
      check(log.originalsIntact)
      log.phase = 'done'
      log.status = 'captured'
    },
    { commandName: 'Atelier · Grouped stress' }
  )
} catch (e) {
  log.error = String(e)
  log.status = 'failed'
}
await publish()
