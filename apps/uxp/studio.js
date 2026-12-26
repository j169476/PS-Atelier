// Studio receives an authenticated digest and a unique job ID. It opens only
// a staged file in its data folder, never an already open document.
function studioController(config, folder) {
  const { app, core, constants: C, action, imaging } = require('photoshop')
  const { host, storage } = require('uxp')
  const path = (v) => String(v).replace(/\\/g, '/')
  const check = (v) => {
    if (!v) throw Error('PROTECTED')
  }
  const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
  const bytes = async (entry) => new Uint8Array(await entry.read({ format: storage.formats.binary }))
  const state = () =>
    JSON.stringify(
      Array.from(app.documents, (d) => [d.id, d.activeHistoryState.id, d.saved]).sort((a, b) => a[0] - b[0])
    )
  return async (id, args, alive) => {
    const { unit, hash } = args
    const proof = { unit, phase: 'load', undo: false, reopened: false }
    const status = () => ({ id, host: host.version, proof })
    try {
      check(
        photoshopVersions.includes(host.version) &&
          path(folder.nativePath) === config.data &&
          args.op === 'project' &&
          /^[a-f0-9-]{36}$/.test(unit)
      )
      const prefix = 'Studio-' + unit + '-'
      async function input(name, digest) {
        const entry = await folder.getEntry(prefix + name)
        check(entry.isFile && path(entry.nativePath) === config.data + '/' + prefix + name)
        const data = await bytes(entry)
        check(data.length <= 134217728 && hex(nacl.hash(data)) === digest)
        return { entry, data }
      }
      const job = await input('job.json', hash)
      const spec = JSON.parse(String.fromCharCode.apply(null, job.data))
      const { width, height } = spec
      check(
        width >= 64 &&
          height >= 64 &&
          width <= 4096 &&
          height <= 4096 &&
          width * height <= 12582912 &&
          spec.unit === unit
      )
      proof.phase = 'source'
      const source = spec.source ? (await input('source.psd', spec.source)).entry : null
      const output = await folder.createFile(prefix + 'result.psd', { overwrite: false })
      const parts = []
      for (const [i, op] of spec.ops.entries()) {
        const p = {}
        if (op.rgba) p.rgba = (await input(i + '.rgba', op.rgba)).data
        if (op.gray) p.gray = (await input(i + '.gray', op.gray)).data
        parts.push(p)
      }
      await core.executeAsModal(
        async (ctx) => {
          const old = Array.from(app.documents, (d) => d.id),
            prior = app.activeDocument?.id,
            before = state()
          let doc, entry
          const owner = () =>
            doc &&
            app.activeDocument?.id === doc.id &&
            !old.includes(doc.id) &&
            app.documents.length === old.length + 1 &&
            (!entry || path(doc.path) === path(entry.nativePath))
          const guard = () =>
            check(
              alive() &&
                !ctx.isCancelled &&
                owner() &&
                doc.width === width &&
                doc.height === height &&
                doc.mode === 'RGBColorMode' &&
                doc.bitsPerChannel === 'bitDepth8' &&
                doc.colorProfileName === 'sRGB IEC61966-2.1'
            )
          const close = async () => {
            if (owner()) {
              await doc.closeWithoutSaving()
              doc = null
            }
          }
          async function open(file) {
            check(state() === before)
            entry = file
            await app.open(file)
            doc = app.activeDocument
            guard()
            check(doc.saved && !doc.selection.bounds)
          }
          async function pixels() {
            guard()
            const { imageData: im, sourceBounds } = await imaging.getPixels({
              documentID: doc.id,
              sourceBounds: { left: 0, top: 0, right: width, bottom: height },
              componentSize: 8,
              colorSpace: 'RGB',
              colorProfile: 'sRGB IEC61966-2.1',
              applyAlpha: false,
            })
            try {
              const data = new Uint8Array(await im.getData({ chunky: true }))
              if (im.components === 4)
                for (let i = 3; i < data.length; i += 4) if (!data[i]) data.fill(0, i - 3, i)
              return {
                data,
                rect: JSON.stringify([
                  sourceBounds.left,
                  sourceBounds.top,
                  im.width,
                  im.height,
                  im.components,
                ]),
              }
            } finally {
              im.dispose()
            }
          }
          const matches = (a, b) => a.rect === b.rect && equal(a.data, b.data)
          async function confirm(expected) {
            for (let i = 0; i < 4; i++) {
              if (matches(expected, await pixels())) return true
              await new Promise((done) => setTimeout(done, 80))
            }
            return false
          }
          async function run(desc) {
            guard()
            const [r] = await action.batchPlay([{ ...desc, _options: { dialogOptions: 'silent' } }], {})
            check(r && r._obj !== 'error' && !(r.result < 0))
            guard()
          }
          function find(id) {
            const all = (ls) =>
              Array.from(ls).flatMap((l) => (l.kind === 'group' ? [l, ...all(l.layers)] : [l]))
            const found = all(doc.layers).filter((l) => l.id === id)
            check(found.length === 1)
            return found[0]
          }
          async function select(l) {
            await run({ _obj: 'select', _target: [{ _ref: 'layer', _id: l.id }], makeVisible: false })
            check(doc.activeLayers.length === 1 && doc.activeLayers[0].id === l.id)
          }
          async function gray(data, l, create) {
            // Replace only the staged target's plain mask. Updating its pixels in
            // place can leave 25.9's redo composite different from the saved result.
            if (!create)
              await run({
                _obj: 'delete',
                _target: [{ _ref: 'channel', _enum: 'channel', _value: 'mask' }],
                apply: false,
              })
            await run({
              _obj: 'make',
              new: { _class: 'channel' },
              at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
              using: { _enum: 'userMaskEnabled', _value: 'revealAll' },
            })
            check(data.length === width * height)
            const im = await imaging.createImageDataFromBuffer(data, {
              components: 1,
              colorSpace: 'Grayscale',
              colorProfile: 'Gray Gamma 2.2',
              chunky: false,
              width,
              height,
            })
            try {
              guard()
              await imaging.putLayerMask({
                documentID: doc.id,
                layerID: l.id,
                imageData: im,
                replace: true,
                targetBounds: { left: 0, top: 0 },
              })
            } finally {
              im.dispose()
            }
          }
          try {
            proof.phase = 'open'
            if (source) await open(source)
            else {
              check(alive() && !ctx.isCancelled)
              await app.documents.add({
                name: 'Studio-' + unit,
                width,
                height,
                resolution: spec.dpi,
                mode: C.NewDocumentMode.RGB,
                fill: spec.transparent ? C.DocumentFill.TRANSPARENT : C.DocumentFill.WHITE,
                depth: 8,
                profile: 'sRGB IEC61966-2.1',
              })
              proof.phase = 'identify'
              for (let tries = 0; tries < 12; tries++) {
                const candidates = Array.from(app.documents).filter((d) => !old.includes(d.id))
                if (
                  candidates.length === 1 &&
                  app.activeDocument.id === candidates[0].id &&
                  candidates[0].name === 'Studio-' + unit
                ) {
                  doc = app.activeDocument
                  break
                }
                await new Promise((done) => setTimeout(done, 50))
              }
              guard()
              check(doc.layers.length === 1 && doc.pathItems.length === 0 && !doc.selection.bounds)
            }
            proof.phase = 'read'
            const start = doc.activeHistoryState
            const original = spec.undo ? await pixels() : null
            const created = []
            if (spec.ops.length) {
              proof.phase = 'history'
              const token = await ctx.hostControl.suspendHistory({
                documentID: doc.id,
                name: 'Atelier · Studio',
              })
              check(token != null && token !== 4294967295)
              let ok = false
              try {
                for (let i = 0; i < spec.ops.length; i++) {
                  const op = spec.ops[i],
                    part = parts[i]
                  proof.phase = op.kind + '-' + i
                  guard()
                  if (op.kind === 'path') {
                    await usePaths(doc, guard).draw(op.name, [op.part], true, null, null, true)
                  } else if (op.kind === 'group') {
                    check(created.length)
                    await doc.createLayerGroup({ name: op.name, fromLayers: created.slice().reverse() })
                  } else if (op.kind === 'native') {
                    await studioNative(op, run, find, select, guard, doc)
                  } else {
                    const l = op.kind === 'new' ? await doc.createLayer({ name: op.name }) : find(op.id)
                    if (op.kind === 'new') created.push(l)
                    check(!l.allLocked && !l.isBackgroundLayer)
                    if (op.kind === 'meta') {
                      if (op.rename !== undefined) l.name = op.rename
                      if (op.visible !== undefined) l.visible = op.visible
                      if (op.opacity !== undefined) l.opacity = op.opacity
                      if (op.above !== undefined) await l.move(find(op.above), C.ElementPlacement.PLACEBEFORE)
                      if (op.duplicate)
                        await l.duplicate().then((copy) => {
                          copy.name = op.duplicate
                        })
                    } else {
                      check(l.kind === 'pixel' && l.visible && !l.pixelsLocked && !l.transparentPixelsLocked)
                      await select(l)
                      if (part.rgba) await liveWrite(doc, l, op.box, part.rgba, guard)
                      if (part.gray) await gray(part.gray, l, op.kind === 'new' || op.create)
                      if (op.clip)
                        await run({
                          _obj: 'groupEvent',
                          _target: [{ _ref: 'layer', _enum: 'ordinal', _value: 'targetEnum' }],
                        })
                    }
                  }
                  guard()
                }
                ok = true
              } finally {
                await ctx.hostControl.resumeHistory(token, ok)
              }
            }
            if (original) {
              proof.phase = 'undo'
              const end = doc.activeHistoryState,
                expected = await pixels()
              check(start.id !== end.id && !matches(expected, original))
              doc.activeHistoryState = start
              check(doc.activeHistoryState.id === start.id && (await confirm(original)))
              proof.phase = 'redo'
              doc.activeHistoryState = end
              check(doc.activeHistoryState.id === end.id)
              proof.phase = 'redo-image'
              check(await confirm(expected))
              proof.undo = true
            }
            proof.phase = 'save'
            guard()
            const visible = await pixels()
            await doc.saveAs.psd(output, { layers: true, embedColorProfile: true }, false)
            entry = output
            guard()
            check(doc.saved)
            await close()
            proof.phase = 'reopen'
            await open(output)
            check(await confirm(visible))
            proof.reopened = true
          } finally {
            await close()
          }
          proof.phase = 'originals'
          check(state() === before && app.activeDocument?.id === prior)
          proof.phase = 'done'
        },
        { commandName: 'Atelier · Local project' }
      )
    } catch (e) {
      console.warn('Studio stopped', proof.phase, Number(e.number) || 0)
      proof.phase = 'failed-' + proof.phase + '-' + (Number(e.number) || 0)
    }
    return status()
  }
}
async function studioNative(op, run, find, select, guard, doc) {
  const px = (n) => ({ _unit: 'pixelsUnit', _value: n })
  const rgb = ([red, grain, blue]) => ({ _obj: 'RGBColor', red, grain, blue })
  const { effect, name, colors } = op
  if (effect === 'smart' || effect === 'blur') {
    await select(find(op.id))
    if (effect === 'smart') await run({ _obj: 'newPlacedLayer' })
    else await run({ _obj: 'gaussianBlur', radius: px(op.radius) })
    return
  }
  const using = { _obj: 'contentLayer', name }
  if (effect === 'gradient') {
    const gradient = {
      _obj: 'gradientClassEvent',
      name,
      gradientForm: { _enum: 'gradientForm', _value: 'customStops' },
      interfaceIconFrameDimmed: 4096,
      colors: colors.map((c, i) => ({
        _obj: 'colorStop',
        color: rgb(c),
        type: { _enum: 'colorStopType', _value: 'userStop' },
        location: i * 4096,
        midpoint: 50,
      })),
      transparency: colors.map((c, i) => ({
        _obj: 'transferSpec',
        opacity: { _unit: 'percentUnit', _value: 100 },
        location: i * 4096,
        midpoint: 50,
      })),
    }
    using.type = {
      _obj: 'gradientLayer',
      angle: { _unit: 'angleUnit', _value: op.angle ?? 90 },
      type: { _enum: 'gradientType', _value: 'linear' },
      gradient,
    }
  } else if (effect === 'shape') {
    using.type = { _obj: 'solidColorLayer', color: rgb(colors[0]) }
    const w = doc.width,
      h = doc.height
    const b = op.box || {
      left: Math.round(0.25 * w),
      right: Math.round(0.75 * w),
      top: Math.round(0.25 * h),
      bottom: Math.round(0.75 * h),
    }
    using.shape = {
      _obj: 'rectangle',
      top: px(b.top),
      left: px(b.left),
      bottom: px(b.bottom),
      right: px(b.right),
    }
  } else throw Error('INVALID_TEMPLATE')
  await run({ _obj: 'make', _target: [{ _ref: 'contentLayer' }], using })
  guard()
  doc.activeLayers[0].name = name
}
