// Single-use file transport. Loaded after photoshop.js.
const uxp = require('uxp')
const folder = await uxp.storage.localFileSystem.getEntryWithUrl(request.dir)
const output = await readPhotoshop(request, async (bytes) => {
  const file = await folder.createFile('pixels.bin', { overwrite: false })
  await file.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
    format: uxp.storage.formats.binary,
  })
})
const report = await folder.createFile('response.json', { overwrite: false })
await report.write(JSON.stringify(output))
