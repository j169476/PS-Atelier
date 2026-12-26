// An isolated save-as-copy and an independently requested reopen. There is
// no command for opening arbitrary paths or closing a user-owned document.
function checkpointController(config, state) {
  const { app, core, imaging } = require('photoshop')
  const { host, storage } = require('uxp')
  const path = (value) => String(value).replace(/\\/g, '/')
  const check = (ok, code = 'CHECKPOINT_FAILED') => {
    if (!ok) throw Error(code)
  }
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
  const profile = 'sRGB IEC61966-2.1'
  function structure(doc) {
    check(
      doc.width === 1024 &&
        doc.height === 1024 &&
        doc.mode === 'RGBColorMode' &&
        doc.artboards?.length === 0 &&
        doc.bitsPerChannel === 'bitDepth8' &&
        doc.colorProfileName === profile &&
        !doc.selection.bounds &&
        doc.channels.length === 3 &&
        doc.activeChannels.length === 3
    )
    return JSON.stringify({
      layers: Array.from(doc.layers, (l) => {
        const b = l.boundsNoEffects
        return [
          l.name,
          l.kind,
          l.visible,
          l.opacity,
          l.blendMode,
          l.allLocked,
          l.pixelsLocked,
          l.positionLocked,
          l.transparentPixelsLocked,
          b ? [b.left, b.top, b.right, b.bottom] : null,
        ]
      }),
      paths: Array.from(doc.pathItems, (p) => [
        p.name,
        p.kind,
        Array.from(p.subPathItems, (s) => [
          s.closed,
          s.operation,
          Array.from(s.pathPoints, (pt) => [pt.anchor, pt.leftDirection, pt.rightDirection, pt.kind]),
        ]),
      ]),
    })
  }
  async function composite(doc) {
    const sourceBounds = { left: 0, top: 0, right: 1024, bottom: 1024 }
    const r = await imaging.getPixels({
      documentID: doc.id,
      sourceBounds,
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: profile,
      applyAlpha: false,
    })
    const im = r.imageData
    try {
      check(
        r.level === 0 &&
          im?.width === 1024 &&
          im.height === 1024 &&
          im.colorProfile === profile &&
          [3, 4].includes(im.components) &&
          Object.keys(sourceBounds).every((k) => r.sourceBounds[k] === sourceBounds[k])
      )
      const data = new Uint8Array(await im.getData({ chunky: true }))
      check(data.length === 1048576 * im.components)
      if (im.components === 4) return hex(nacl.hash(data))
      const rgba = new Uint8Array(4194304)
      for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
        rgba[j] = data[i]
        rgba[j + 1] = data[i + 1]
        rgba[j + 2] = data[i + 2]
        rgba[j + 3] = 255
      }
      return hex(nacl.hash(rgba))
    } finally {
      if (im) im.dispose()
    }
  }
  return async (request, args, alive) => {
    const result = { id: request.id, host: host.version }
    let stage = 'guard'
    try {
      const { checkpointId, phase, workKey, key, version } = args
      const save = phase === 'save'
      check(
        config.paint === true &&
          photoshopVersions.includes(host.version) &&
          args.op === 'checkpoint' &&
          (save ||
            (phase === 'reopen' && typeof args.digest === 'string' && /^[0-9a-f]{128}$/.test(args.digest))) &&
          typeof checkpointId === 'string' &&
          uuid.test(checkpointId) &&
          Object.keys(args).sort().join(',') ===
            (save
              ? 'checkpointId,key,op,phase,version,workKey'
              : 'checkpointId,digest,key,op,phase,version,workKey'),
        'PROTECTED'
      )
      const before = state.getLast()
      check(before?.session === request.instance, 'STALE_BINDING')
      const name = 'stage-' + checkpointId + '.psd'
      const target = config.data + '/' + name
      let proof
      await core.executeAsModal(
        async (ctx) => {
          const guard = () => check(alive() && !ctx.isCancelled, 'CANCELLED')
          guard()
          const work = state.currentWork()
          const owned = state.getOwned()
          check(
            work &&
              owned.key === workKey &&
              key === request.instance + ':' + work.id &&
              owned.version === version,
            'STALE_BINDING'
          )
          const unchanged = async () => {
            check(app.activeDocument?.id === work.id, 'INACTIVE')
            const snap = await state.snapshot(request)
            check(
              app.documents.length === snap.docs.length && before.stamp === JSON.stringify(snap.docs),
              'STALE_REVISION'
            )
          }
          await unchanged()
          stage = 'shape'
          const shape = structure(work)
          const original = await composite(work)
          const root = await storage.localFileSystem.getDataFolder()
          check(path(root.nativePath) === config.data, 'ACCESS_DENIED')
          guard()
          if (save) {
            stage = 'save-copy'
            check(!(await root.getEntries()).some((e) => e.name.toLowerCase() === name))
            const entry = await root.createFile(name, { overwrite: false })
            check(path(entry.nativePath) === target)
            guard()
            await work.saveAs.psd(entry, { layers: true, embedColorProfile: true }, true)
          } else {
            stage = 'verify-file'
            const entry = await root.getEntry(name)
            check(entry.isFile && path(entry.nativePath) === target)
            const bytes = new Uint8Array(await entry.read({ format: storage.formats.binary }))
            check(bytes.length <= 33554432 && hex(nacl.hash(bytes)) === args.digest)
            guard()
            stage = 'open'
            const prior = Array.from(app.documents, (d) => d.id)
            const returned = await app.open(entry)
            const copy = await state.confirmOpened(returned, prior, name, false, () => true)
            check(copy.saved && path(copy.path) === target && copy.id !== work.id)
            const copyVersion = copy.activeHistoryState.id
            try {
              stage = 'compare-structure'
              check(structure(copy) === shape)
              stage = 'compare-pixels'
              check((await composite(copy)) === original)
            } finally {
              // Even a failed check may only close our exact, untouched temporary tab.
              check(
                copy.saved &&
                  path(copy.path) === target &&
                  copy.activeHistoryState.id === copyVersion &&
                  app.activeDocument.id === copy.id &&
                  !prior.includes(copy.id)
              )
              await copy.closeWithoutSaving()
              check(!Array.from(app.documents).some((d) => d.id === copy.id))
              if (app.activeDocument.id !== work.id) app.activeDocument = work
            }
          }
          stage = 'verify-source'
          guard()
          await unchanged()
          check(structure(work) === shape && (await composite(work)) === original)
          proof = { phase, checkpointId, composite: original }
        },
        { commandName: 'PS Atelier · Checkpoint' }
      )
      check(proof)
      return { ...result, proof }
    } catch (e) {
      console.warn(
        'Atelier checkpoint',
        stage,
        e.number || 0,
        String(e.stack || '').match(/main\.js:\d+:\d+/)?.[0] || ''
      )
      const known = ['PROTECTED', 'STALE_BINDING', 'STALE_REVISION', 'INACTIVE', 'ACCESS_DENIED', 'CANCELLED']
      return {
        ...result,
        error: e.number === 9 ? 'BUSY' : known.includes(e.message) ? e.message : 'CHECKPOINT_FAILED',
      }
    }
  }
}
