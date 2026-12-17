// Compiled into the opt-in grouped-study panel only. Each phase opens an
// exclusive copy, never takes an existing tab as its destination.
function retouchController(config, folder, secret) {
  const { app, core, imaging } = require('photoshop')
  const { storage, host } = require('uxp')
  const program = config.retouch
  const codec = proofCodec(nacl, secret, unhex(config.server), config.id)
  const path = (entry) => String(entry).replace(/\\/g, '/')
  const check = (ok) => {
    if (!ok) throw Error('UNVERIFIED')
  }
  const digest = (bytes) => hex(nacl.hash(bytes))
  const binary = { format: storage.formats.binary }
  const bytes = async (entry) => new Uint8Array(await entry.read(binary))
  const prefix = 'Atelier-' + config.id.slice(7) + '-'
  const file = async (name) => {
    const entry = await folder.getEntry(prefix + name)
    check(entry.isFile && path(entry.nativePath) === config.data + '/' + prefix + name)
    return entry
  }
  const fresh = async (name) => {
    const entry = await folder.createFile(prefix + name, { overwrite: false })
    check(path(entry.nativePath) === config.data + '/' + prefix + name)
    return entry
  }
  async function composite(doc) {
    const b = { left: 0, top: 0, right: 1600, bottom: 1200 }
    const { imageData: im, level } = await imaging.getPixels({
      documentID: doc.id,
      sourceBounds: b,
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: 'sRGB IEC61966-2.1',
      applyAlpha: false,
    })
    try {
      check(level === 0 && im.width === 1600 && im.height === 1200 && [3, 4].includes(im.components))
      const raw = await im.getData({ chunky: true })
      check(raw.length === im.components * 1600 * 1200)
      if (im.components === 3) return digest(new Uint8Array(raw))
      const rgb = new Uint8Array(1600 * 1200 * 3)
      for (let i = 0, j = 0; i < raw.length; i += 4) {
        check(raw[i + 3] === 255)
        rgb[j++] = raw[i]
        rgb[j++] = raw[i + 1]
        rgb[j++] = raw[i + 2]
      }
      return digest(rgb)
    } finally {
      im.dispose()
    }
  }
  return async function execute(id, args, alive) {
    const result = { id, host: host.version }
    const { stage, requestId, ticket, before } = args
    let phase = 'validate'
    try {
      check(path(folder.nativePath) === config.data && [1, 2].includes(stage))
      check(
        args.op === 'retouch' && Object.keys(args).sort().join(',') === 'before,op,requestId,stage,ticket'
      )
      check(/^[0-9a-f-]{36}$/.test(requestId) && /^[0-9a-f]{64}$/.test(ticket))
      const plugin = await storage.localFileSystem.getPluginFolder()
      let source
      if (stage === 1) {
        check(before === program.source)
        source = await plugin.getEntry('source.psd')
      } else {
        const last = codec.open(await bytes(await file('1.bin')))
        check(
          last.stage === 1 &&
            last.before === program.source &&
            last.after === before &&
            last.requestId !== requestId
        )
        source = await file('1.psd')
      }
      phase = 'input'
      const input = await bytes(source)
      check(alive() && input.length <= 67108864 && digest(input) === before)
      const targets = stage === 1 ? program.targets.slice(0, 2) : program.targets.slice(2)
      const planes = []
      for (const t of targets) {
        const data = await bytes(await plugin.getEntry(t.file))
        check(
          digest(data) === t.hash &&
            data.length === 4 * (t.bounds.right - t.bounds.left) * (t.bounds.bottom - t.bounds.top)
        )
        planes.push(data)
      }
      const work = await fresh('work-' + stage + '.psd')
      await work.write(input.buffer, binary)
      const receipt = await fresh(stage + '.bin')
      const output = await fresh(stage + '.psd')
      await core.executeAsModal(
        async (ctx) => {
          const active = () => check(alive() && !ctx.isCancelled)
          active()
          const prior = Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved])
          const originals = () =>
            check(
              prior.every(([id, history, saved]) => {
                const d = Array.from(app.documents).find((doc) => doc.id === id)
                return d && d.activeHistoryState.id === history && d.saved === saved
              })
            )
          check(digest(await bytes(work)) === before)
          phase = 'open'
          active()
          const doc = await app.open(work)
          phase = 'bind'
          const guard = () => {
            active()
            check(
              doc &&
                doc.id === app.activeDocument.id &&
                app.documents.length === prior.length + 1 &&
                !prior.some(([id]) => id === doc.id)
            )
            check(
              doc.width === 1600 &&
                doc.height === 1200 &&
                doc.mode === 'RGBColorMode' &&
                doc.artboards?.length === 0 &&
                doc.bitsPerChannel === 'bitDepth8' &&
                doc.colorProfileName === 'sRGB IEC61966-2.1'
            )
            check(!doc.selection.bounds && doc.channels.length === 3 && doc.activeChannels.length === 3)
            check(doc.layers.length === program.groups + 1 && doc.pathItems.length === program.paths)
          }
          guard()
          originals()
          check(doc.saved && path(doc.path) === path(work.nativePath))
          const start = doc.activeHistoryState
          const first = await composite(doc)
          const title = stage === 1 ? 'Atelier · Warm lights' : 'Atelier · Bend hair tip'
          phase = 'suspend'
          const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: title })
          check(token != null && token !== 4294967295)
          let commit = false
          try {
            for (const [i, t] of targets.entries()) {
              guard()
              phase = 'layer-' + i
              const group = Array.from(doc.layers).find((g) => g.id === t.group)
              check(group && group.visible && !group.allLocked)
              const layer = Array.from(group.layers).find((l) => l.id === t.id)
              check(
                layer &&
                  layer.name === t.name &&
                  layer.kind === 'pixel' &&
                  layer.visible &&
                  !layer.allLocked &&
                  !layer.pixelsLocked &&
                  !layer.transparentPixelsLocked
              )
              phase = 'write-' + i
              const bound = () => {
                guard()
                check(path(doc.path) === path(work.nativePath))
              }
              await liveWrite(doc, layer, t.bounds, planes[i], bound)
              await liveFrame(doc, bound, 230)
            }
            guard()
            commit = true
          } finally {
            await ctx.hostControl.resumeHistory(token, commit)
          }
          phase = 'history'
          guard()
          const end = doc.activeHistoryState
          check(start.id !== end.id)
          const final = await composite(doc)
          check(final !== first)
          if (stage === 2) {
            phase = 'undo'
            guard()
            doc.activeHistoryState = start
            guard()
            check(doc.activeHistoryState.id === start.id && (await composite(doc)) === first)
            phase = 'redo'
            guard()
            doc.activeHistoryState = end
            guard()
            check(doc.activeHistoryState.id === end.id && (await composite(doc)) === final)
          }
          phase = 'save'
          guard()
          originals()
          await doc.saveAs.psd(output, { layers: true, embedColorProfile: true }, false)
          phase = 'saved'
          guard()
          originals()
          check(
            doc.saved && path(doc.path) === path(output.nativePath) && doc.activeHistoryState.id === end.id
          )
          const proof = {
            stage,
            requestId,
            ticket,
            before,
            after: digest(await bytes(output)),
            document: doc.id,
            start: start.id,
            end: end.id,
            first,
            final,
            undo: stage === 2,
          }
          if (stage === 1) {
            phase = 'close'
            guard()
            check(
              doc.saved && path(doc.path) === path(output.nativePath) && doc.activeHistoryState.id === end.id
            )
            await doc.closeWithoutSaving()
            check(app.documents.length === prior.length)
            originals()
          }
          phase = 'receipt'
          const sealed = codec.seal(proof)
          await receipt.write(sealed.buffer, binary)
          check(codec.open(await bytes(receipt)).after === proof.after)
          result.proof = { stage, requestId, after: proof.after }
        },
        { commandName: stage === 1 ? 'Atelier · Warm lights' : 'Atelier · Bend hair tip', interactive: true }
      )
    } catch (e) {
      console.warn('Atelier retouch', phase, String(e))
      try {
        check([1, 2].includes(stage) && phase !== 'validate')
        const entry = await fresh(stage + '.failure')
        await entry.write(phase + ' ' + String(e.number || '') + ' ' + String(e.message || e).slice(0, 220))
      } catch {}
      return { id, host: host.version, error: 'UNVERIFIED' }
    }
    return result
  }
}
