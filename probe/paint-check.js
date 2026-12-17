// Only a command-line developer can build this single-use test for known IDs.
// Save independent evidence before exercising one native undo on this work.
const ps = require('photoshop')
const { app, core, action, imaging } = ps
const fs = require('uxp').storage.localFileSystem
const folder = spec.panel ? await fs.getDataFolder() : await fs.getEntryWithUrl(spec.dir)
const file = await folder.createFile('report.json', { overwrite: false })
const report = { status: 'running', stage: 'initial' }
const flush = () => file.write(JSON.stringify(report, null, 2))
await flush()
const check = (v) => {
  if (!v) throw Error('QA guard failed at ' + report.stage)
}
const path = (d) => String(d.path).replace(/\\/g, '/')
const d = app.activeDocument
const source = Array.from(app.documents).find((s) => s.name === 'A0-manual.psd' && path(s) === spec.source)
const sourceID = source?.activeHistoryState.id
function guard() {
  check(
    app.documents.length === 2 &&
      source &&
      source.saved &&
      source.activeHistoryState.id === sourceID &&
      app.activeDocument.id === spec.documentID &&
      d.id === spec.documentID &&
      d.name === spec.name &&
      path(d) === spec.target &&
      d.width === 1024 &&
      d.height === 1024
  )
}
function top() {
  guard()
  check(
    d.activeHistoryState.id === spec.historyID &&
      d.activeHistoryState.name === 'PS Atelier · Paint' &&
      d.layers.length === spec.layers + 1 &&
      d.layers[0].name === spec.layerName &&
      !d.saved
  )
}
async function hash() {
  const { imageData } = await imaging.getPixels({
    documentID: d.id,
    componentSize: 8,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1',
    applyAlpha: false,
  })
  try {
    check(imageData.width === 1024 && imageData.height === 1024 && [3, 4].includes(imageData.components))
    const bytes = await imageData.getData({ chunky: true })
    const data = new Uint8Array(1024 * 1024 * 4)
    if (imageData.components === 4) data.set(bytes)
    else
      for (let i = 0, j = 0; i < bytes.length; i += 3, j += 4) {
        data[j] = bytes[i]
        data[j + 1] = bytes[i + 1]
        data[j + 2] = bytes[i + 2]
        data[j + 3] = 255
      }
    return Array.from(nacl.hash(data), (n) => n.toString(16).padStart(2, '0')).join('')
  } finally {
    imageData.dispose()
  }
}
try {
  await core.executeAsModal(
    async (ctx) => {
      top()
      check((await hash()) === spec.painted)
      report.stage = 'retain'
      const entry = await folder.createFile('painted.psd', { overwrite: false })
      top()
      await d.saveAs.psd(entry, { layers: true, embedColorProfile: true }, true)
      report.retained = true
      report.stage = 'undo'
      top()
      const [undo] = await action.batchPlay(
        [
          {
            _obj: 'select',
            _target: [{ _ref: 'historyState', _enum: 'ordinal', _value: 'previous' }],
            _options: { dialogOptions: 'silent' },
          },
        ],
        {}
      )
      check(undo && undo._obj !== 'error')
      guard()
      check(d.layers.length === spec.layers && (await hash()) === spec.initial)
      report.undoSteps = 1
      report.undoPixelsVerified = true
      report.baselineSaved = d.saved
      const start = d.activeHistoryState.id
      const commands = [
        { op: 'layer.create', position: 'top', name: 'T14 QA transient' },
        {
          op: 'pixel.fillRect',
          target: 'created',
          bounds: { left: 29, top: 67, right: 45, bottom: 85 },
          rgb: [23, 34, 56],
        },
      ]
      for (const mode of ['fault', 'cancel']) {
        report.stage = mode
        guard()
        check(d.activeHistoryState.id === start && d.layers.length === spec.layers)
        let put = 0,
          alive = true
        const proxy = {
          app,
          constants: ps.constants,
          imaging: {
            getPixels: (opts) => imaging.getPixels(opts),
            createImageDataFromBuffer: (bytes, opts) => imaging.createImageDataFromBuffer(bytes, opts),
            async putPixels(opts) {
              check(
                opts.documentID === d.id &&
                  opts.layerID === d.layers[0].id &&
                  d.layers[0].name === commands[0].name
              )
              await imaging.putPixels(opts)
              put++
              if (mode === 'fault') throw Error('Injected after write')
              alive = false
            },
          },
        }
        // The QA builder passes the same implementation as the production panel.
        const { performPaint, preparePlane } = forHost(() => proxy)
        const outcome = await performPaint(
          ctx,
          d,
          commands,
          preparePlane(commands),
          () => alive,
          Date.now() + 90000,
          () => {}
        )
        guard()
        check(
          put === 1 &&
            outcome.outcome === 'rolledBack' &&
            Boolean(outcome.cancelled) === (mode === 'cancel') &&
            d.activeHistoryState.id === start &&
            d.layers.length === spec.layers &&
            (await hash()) === spec.initial
        )
        report[mode] = { writes: put, rolledBack: true, history: true, pixels: true, layers: true }
      }
      report.stage = 'close'
      guard()
      check(d.activeHistoryState.id === start && d.layers.length === spec.layers)
      if (!d.saved) {
        const restored = await folder.createFile('restored.psd', { overwrite: false })
        guard()
        check(d.activeHistoryState.id === start && (await hash()) === spec.initial)
        await d.saveAs.psd(restored, { layers: true, embedColorProfile: true }, false)
        check(d.path === restored.nativePath && (await hash()) === spec.initial)
        report.restoredCopy = true
      }
      check(d.saved && app.activeDocument.id === spec.documentID && d.layers.length === spec.layers)
      await d.closeWithoutSaving()
      report.restored =
        app.documents.length === 1 &&
        app.activeDocument.id === source.id &&
        source.saved &&
        source.activeHistoryState.id === sourceID
      check(report.restored)
    },
    { commandName: 'PS Atelier · Verify paint history' }
  )
  report.status = 'passed'
} catch (e) {
  report.status = 'stopped'
  report.error = String(e).slice(0, 180)
  report.stack = String(e.stack || '').slice(0, 300)
}
await flush()
