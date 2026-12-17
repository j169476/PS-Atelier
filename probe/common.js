const ps = require('photoshop')
const { app, core, action, imaging, constants: C } = ps
const uxp = require('uxp')
const folder = await uxp.storage.localFileSystem.getEntryWithUrl(run.dir)
const reportFile = await folder.createFile('report.json', { overwrite: false })
const log = { id: run.id, started: new Date().toISOString(), status: 'running', steps: [] }
const flush = () => reportFile.write(JSON.stringify(log, null, 2))
const describe = (e) => String(e) + ' @ ' + String((e && e.stack) || '').slice(0, 500)
function check(value, message) {
  if (!value) throw new Error(message)
}
async function command(desc) {
  const [r] = await action.batchPlay([{ ...desc, _options: { dialogOptions: 'silent' } }], {})
  check(r && r._obj !== 'error', (r && r.message) || desc._obj + ' failed')
  return r
}
const property = (key) =>
  command({
    _obj: 'get',
    _target: [{ _property: key }, { _ref: 'application', _enum: 'ordinal', _value: 'targetEnum' }],
  })
const selectTool = (name) => command({ _obj: 'select', _target: [{ _ref: name }] })
const profile = 'sRGB IEC61966-2.1'
const newDocument = () =>
  app.documents.add({
    name: run.id,
    width: 1024,
    height: 1024,
    resolution: 72,
    mode: C.NewDocumentMode.RGB,
    fill: C.DocumentFill.WHITE,
    depth: 8,
    profile,
  })
async function execute(fn) {
  try {
    log.host = { version: uxp.host.version, language: uxp.host.uiLocale, documents: app.documents.length }
    await flush()
    await core.executeAsModal(fn, { commandName: 'PS Atelier A0' })
    log.status = 'completed'
  } catch (e) {
    log.status = 'failed'
    log.error = describe(e)
  }
  log.finished = new Date().toISOString()
  await flush()
}
