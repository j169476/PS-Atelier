// Open only the pinned bytes in a new tab. Never save, flatten or close
// the original. The host rejects a changed or unexpected active tab.
function exportController(config, folder) {
  const { app, core, imaging } = require('photoshop')
  const { storage, host } = require('uxp')
  const p = config.edition
  const check = (ok) => {
    if (!ok) throw Error('UNVERIFIED')
  }
  const path = (x) => String(x).replace(/\\/g, '/')
  const profile = 'sRGB IEC61966-2.1'
  function structure(actual, expected, parentVisible = true) {
    check(actual.length === expected.length)
    for (let i = 0; i < expected.length; i++) {
      const l = actual[i],
        e = expected[i]
      check(l.name === e.name && (!parentVisible || l.visible === !e.hidden))
      if (e.children) structure(l.layers, e.children, parentVisible && !e.hidden)
      else check(l.kind === 'pixel' || l.kind === 'text')
    }
  }
  async function composite(doc) {
    const { width, height } = p
    const { imageData: im, level } = await imaging.getPixels({
      documentID: doc.id,
      sourceBounds: { left: 0, top: 0, right: width, bottom: height },
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: profile,
      applyAlpha: false,
    })
    try {
      check(
        level === 0 &&
          im.width === width &&
          im.height === height &&
          im.colorProfile === profile &&
          [3, 4].includes(im.components)
      )
      const raw = new Uint8Array(await im.getData({ chunky: true }))
      check(raw.length === width * height * im.components)
      if (im.components === 3) return hex(nacl.hash(raw))
      const rgb = new Uint8Array(width * height * 3)
      for (let i = 0, j = 0; i < raw.length; i += 4) {
        check(raw[i + 3] === 255)
        rgb[j++] = raw[i]
        rgb[j++] = raw[i + 1]
        rgb[j++] = raw[i + 2]
      }
      return hex(nacl.hash(rgb))
    } finally {
      im.dispose()
    }
  }
  return async function reopen(id, args, alive) {
    const { exportId, format } = args
    const result = { id, host: host.version }
    let phase = 'entry'
    try {
      check(Object.keys(args).sort().join(',') === 'exportId,format,op' && args.op === 'edition')
      check(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(exportId) && ['psd', 'png'].includes(format))
      check(path(folder.nativePath) === config.data)
      const name = 'Proof-' + exportId + '.' + format
      const file = await folder.getEntry(name)
      check(file.isFile && path(file.nativePath) === config.data + '/' + name)
      const bytes = new Uint8Array(await file.read({ format: storage.formats.binary }))
      check(bytes.length <= 134217728 && hex(nacl.hash(bytes)) === p.digests[format])
      await core.executeAsModal(
        async (ctx) => {
          check(alive() && !ctx.isCancelled)
          const old = Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved])
          const prior = app.activeDocument?.id
          phase = 'open'
          const doc = await app.open(file)
          const version = doc.activeHistoryState.id
          const owned = () =>
            check(
              doc.id === app.activeDocument?.id &&
                !old.some(([id]) => id === doc.id) &&
                app.documents.length === old.length + 1 &&
                doc.saved &&
                doc.activeHistoryState.id === version &&
                path(doc.path) === path(file.nativePath)
            )
          owned()
          try {
            phase = 'profile'
            check(
              doc.width === p.width &&
                doc.height === p.height &&
                doc.mode === 'RGBColorMode' &&
                doc.artboards?.length === 0 &&
                doc.bitsPerChannel === 'bitDepth8' &&
                doc.colorProfileName === profile
            )
            phase = 'layers'
            if (format === 'psd') {
              structure(doc.layers, p.tree)
              check(doc.pathItems.length === p.paths)
            } else check(doc.layers.length === 1 && doc.pathItems.length === 0)
            phase = 'pixels'
            const hash = await composite(doc)
            check(hash === p.composite && alive() && !ctx.isCancelled)
            result.proof = { format, composite: hash, reopened: true }
          } finally {
            owned()
            await doc.closeWithoutSaving()
          }
          phase = 'originals'
          check(app.documents.length === old.length && (!old.length || app.activeDocument?.id === prior))
          check(
            old.every(([id, key, saved]) => {
              const d = Array.from(app.documents).find((v) => v.id === id)
              return d && d.activeHistoryState.id === key && d.saved === saved
            })
          )
        },
        { commandName: 'Atelier · Verify ' + format.toUpperCase() }
      )
      return result
    } catch (e) {
      console.warn('Export proof', phase, String(e))
      if (phase !== 'entry')
        try {
          const log = await folder.createFile('Proof-' + exportId + '.failure', { overwrite: false })
          await log.write(phase)
        } catch {}
      return { id, host: host.version, error: 'UNVERIFIED' }
    }
  }
}
