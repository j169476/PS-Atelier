// An explicit metadata read. Do not change the active document or enter a modal edit.
const { app } = require('photoshop')
const u = require('uxp')
const folder = await u.storage.localFileSystem.getDataFolder()
const report = await folder.createFile('report.json', { overwrite: false })
const record = { host: u.host.version, originalsIntact: true, status: 'captured' }
try {
  const doc = app.documents.length ? app.activeDocument : null
  let path = null
  if (doc) {
    try {
      path = doc.path || null
    } catch {
      /* unsaved document */
    }
  }
  record.document = doc
    ? {
        id: doc.id,
        name: doc.name,
        dirty: !doc.saved,
        width: doc.width,
        height: doc.height,
        path,
      }
    : null
  if ((app.documents.length ? app.activeDocument.id : null) !== (doc ? doc.id : null))
    throw Error('DOCUMENT_CHANGED')
} catch {
  record.status = 'failed'
  record.error = 'DESKTOP_UNAVAILABLE'
}
await report.write(JSON.stringify(record))
