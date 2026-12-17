const { app, action, imaging, core } = require('photoshop')
const uxp = require('uxp')
const folder = await uxp.storage.localFileSystem.getEntryWithUrl(run.dir)
const report = await folder.createFile('inspect.json', { overwrite: false })
const result = {
  id: run.id,
  version: uxp.host.version,
  locale: uxp.host.uiLocale,
  documents: app.documents.length,
  websocket: typeof WebSocket,
  imaging: typeof imaging.getPixels,
  modal: typeof core.executeAsModal,
}
await report.write(JSON.stringify(result, null, 2))
try {
  const [tools, presets] = await action.batchPlay(
    ['tool', 'presetManager'].map((_property) => ({
      _obj: 'get',
      _target: [{ _property }, { _ref: 'application', _enum: 'ordinal', _value: 'targetEnum' }],
    })),
    {}
  )
  result.tool = tools.tool
  result.categories = presets.presetManager.map((p) => [p._obj, p.name.length])
  result.brushes = presets.presetManager
    .find((p) => p._obj === 'brush')
    .name.filter((n) => ['硬边圆', '硬边圆压力大小'].includes(n))
  result.status = 'completed'
} catch (error) {
  result.status = 'failed'
  result.error = String(error)
}
await report.write(JSON.stringify(result, null, 2))
