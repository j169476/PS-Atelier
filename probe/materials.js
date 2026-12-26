// Loaded only by the local fixed-fixture builder. No remote command channel.
const { app, core, imaging, constants: C } = require('photoshop'),
  u = require('uxp')
const fs = u.storage.localFileSystem,
  fmt = u.storage.formats.binary
const base = await fs.getPluginFolder(),
  out = await fs.getDataFolder()
const report = await out.createFile('report.json', { overwrite: false })
const log = { host: u.host.version, status: 'running', phase: 'source', layers: [] }
const publish = () => report.write(JSON.stringify(log))
const check = (v, m) => {
  if (!v) throw Error(m)
}
const norm = (p) => String(p).replace(/\\/g, '/')
const { width, height } = spec,
  profile = 'sRGB IEC61966-2.1'
const full = { left: 0, top: 0, right: width, bottom: height }
const input = async (name, n) => {
  const file = await base.getEntry(name)
  const b = new Uint8Array(await file.read({ format: fmt }))
  check(b.length === width * height * n, 'size')
  return b
}
function compare(a, b, label) {
  check(a.length === b.length, label + ' length')
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i]) throw Error(label + ' at ' + i + ' ' + a[i] + ' vs ' + b[i])
}
async function read(doc, what, layer) {
  const args = { documentID: doc.id, sourceBounds: full, ...(layer ? { layerID: layer.id } : {}) }
  const rgb = what === 'pixels'
  const result = rgb
    ? await imaging.getPixels({
        ...args,
        colorSpace: 'RGB',
        colorProfile: profile,
        componentSize: 8,
        applyAlpha: false,
      })
    : what === 'selection'
      ? await imaging.getSelection(args)
      : await imaging.getLayerMask(args)
  const im = result.imageData
  try {
    const b = result.sourceBounds ?? full
    const bytes = new Uint8Array(await im.getData({ chunky: true }))
    check(
      im.width === b.right - b.left &&
        im.height === b.bottom - b.top &&
        b.left >= 0 &&
        b.top >= 0 &&
        b.right <= width &&
        b.bottom <= height,
      'read bounds'
    )
    check(bytes.length === im.width * im.height * im.components, 'read size')
    if (rgb) {
      check(
        [3, 4].includes(im.components) && im.width === width && im.height === height && result.level === 0,
        'composite'
      )
      return bytes
    }
    check(im.components === 1, 'gray')
    if (bytes.length === width * height) return bytes
    const v = new Uint8Array(width * height)
    for (let y = 0; y < im.height; y++)
      v.set(bytes.subarray(y * im.width, (y + 1) * im.width), (y + b.top) * width + b.left)
    return v
  } finally {
    im?.dispose()
  }
}
async function put(doc, what, data, guard, layer) {
  const opts =
    what === 'pixels'
      ? { components: 4, colorSpace: 'RGB', colorProfile: profile, chunky: true }
      : { components: 1, colorSpace: 'Grayscale', colorProfile: 'Gray Gamma 2.2', chunky: false }
  const im = await imaging.createImageDataFromBuffer(data, { ...opts, width, height })
  try {
    guard()
    if (layer)
      check(
        layer.id === doc.layers[0].id && doc.activeLayers.length === 1 && doc.activeLayers[0].id === layer.id,
        'target'
      )
    const request = { documentID: doc.id, imageData: im, replace: true, targetBounds: { left: 0, top: 0 } }
    if (what === 'selection') await imaging.putSelection(request)
    else if (what === 'mask') await imaging.putLayerMask({ ...request, layerID: layer.id })
    else await imaging.putPixels({ ...request, layerID: layer.id })
  } finally {
    im.dispose()
  }
}
const sourceState = (d) =>
  JSON.stringify([
    d.id,
    d.name,
    d.saved,
    d.activeHistoryState.id,
    d.pathItems.length,
    Array.from(d.layers, (l) => l.id),
    Array.from(d.activeLayers, (l) => l.id),
  ])
const structure = (d) => Array.from(d.layers, (l) => [l.name, l.kind, l.visible, l.opacity])
async function clipped(layer) {
  const [r] = await require('photoshop').action.batchPlay(
    [{ _obj: 'get', _target: [{ _property: 'group' }, { _ref: 'layer', _id: layer.id }] }],
    {}
  )
  check(typeof r?.group === 'boolean', 'clipping state')
  return r.group
}
async function verifyClips(doc) {
  check(doc.layers.length === spec.layers.length + 1, 'layer count')
  for (const [i, s] of spec.layers.entries()) {
    const layer = doc.layers[spec.layers.length - 1 - i]
    check(layer.name === s.name && (await clipped(layer)) === s.clip, 'clipping stack')
  }
}
await publish()
try {
  await core.executeAsModal(
    async (ctx) => {
      const src = app.activeDocument
      check(
        photoshopVersions.includes(u.host.version) &&
          app.documents.length === 1 &&
          src?.saved &&
          norm(src.path) === spec.target &&
          src.layers.length === 18 &&
          src.pathItems.length === 4,
        'source'
      )
      const initial = sourceState(src)
      const active = () => !ctx.isCancelled && sourceState(src) === initial
      async function extra(name, path) {
        for (let i = 0; i < 10; i++) {
          check(active(), 'source changed')
          const all = Array.from(app.documents)
          const fresh = all.filter((d) => d.id !== src.id)
          if (all.length === 2 && fresh.length === 1 && app.activeDocument.id === fresh[0].id) {
            const d = fresh[0]
            check(
              d.name === name &&
                (!path || norm(d.path) === norm(path)) &&
                d.width === width &&
                d.height === height &&
                d.bitsPerChannel === 'bitDepth8' &&
                d.colorProfileName === profile,
              'identity'
            )
            return d
          }
          await new Promise((resolve) => setTimeout(resolve, 60))
        }
        throw Error('identity timeout')
      }
      log.phase = 'new'
      await app.documents.add({
        name: spec.id,
        width,
        height,
        resolution: 72,
        mode: C.NewDocumentMode.RGB,
        fill: C.DocumentFill.WHITE,
        depth: 8,
        profile,
      })
      const doc = await extra(spec.id)
      const id = doc.id
      const owns = () => app.documents.length === 2 && app.activeDocument.id === id && id !== src.id
      const guard = () => check(active() && owns() && doc.name === spec.id, 'changed')
      const entry = await out.createFile('study.psd', { overwrite: false })
      let beforeSave,
        stamp,
        owned = false
      try {
        guard()
        check(
          doc.layers.length === 1 &&
            doc.layers[0].isBackgroundLayer &&
            !doc.selection.bounds &&
            doc.pathItems.length === 0,
          'initial'
        )
        check(
          (await read(doc, 'pixels')).every((x) => x === 255),
          'paper'
        )
        owned = true
        log.phase = 'selection'
        if (!spec.study) {
          const a = await input('selection.gray', 1)
          await put(doc, 'selection', a, guard)
          const saved = await read(doc, 'selection')
          compare(a, saved, 'gray selection')
          const tmp = await input('3.gray', 1)
          await put(doc, 'selection', tmp, guard)
          compare(tmp, await read(doc, 'selection'), 'temporary selection')
          await put(doc, 'selection', saved, guard)
          compare(saved, await read(doc, 'selection'), 'selection restoration')
          guard()
          await doc.selection.deselect()
          check(!doc.selection.bounds, 'deselect')
          log.selectionRestored = true
        }
        log.phase = 'history'
        const token = await ctx.hostControl.suspendHistory({ documentID: id, name: 'PS Atelier · Layers' })
        check(token != null && token !== 4294967295, 'history')
        let commit = false
        try {
          const ids = [doc.layers[0].id]
          for (let i = 0; i < spec.layers.length; i++) {
            const s = spec.layers[i]
            log.phase = 'layer ' + i
            guard()
            const prior = structure(doc)
            const layer = await doc.createLayer({ name: s.name })
            check(!ids.includes(layer.id) && layer.name === s.name, 'layer id')
            ids.unshift(layer.id)
            const rgba = await input(i + '.rgba', 4)
            if (!spec.study && i === 1) {
              log.phase = 'ring'
              const ring = new Uint8Array(width * height)
              for (let p = 0; p < ring.length; p++) ring[p] = rgba[p * 4 + 3]
              await put(doc, 'selection', ring, guard)
              compare(ring, await read(doc, 'selection'), 'ring selection')
              guard()
              check(
                doc.layers[0].id === layer.id &&
                  doc.activeLayers.length === 1 &&
                  doc.activeLayers[0].id === layer.id,
                'fill target'
              )
              const [r] = await require('photoshop').action.batchPlay(
                [
                  {
                    _obj: 'fill',
                    using: { _enum: 'fillContents', _value: 'color' },
                    color: { _obj: 'RGBColor', red: 57, grain: 46, blue: 103 },
                    opacity: { _unit: 'percentUnit', _value: 100 },
                    mode: { _enum: 'blendMode', _value: 'normal' },
                    _options: { dialogOptions: 'silent' },
                  },
                ],
                {}
              )
              check(r && r._obj !== 'error', 'ring fill')
              guard()
              await doc.selection.deselect()
              check(!doc.selection.bounds, 'ring deselect')
              log.ringFilled = true
            } else await put(doc, 'pixels', rgba, guard, layer)
            if (s.clip) {
              log.phase = 'clip ' + i
              guard()
              check(i > 0 && doc.activeLayers[0].id === layer.id, 'clip target')
              const target = [{ _ref: 'layer', _id: layer.id }]
              check(!(await clipped(layer)), 'already clipped')
              const [answer] = await require('photoshop').action.batchPlay(
                [{ _obj: 'groupEvent', _target: target, _options: { dialogOptions: 'silent' } }],
                {}
              )
              check(answer && answer._obj !== 'error' && (await clipped(layer)), 'clip')
              log.clipVerified = true
            }
            if (s.mask) {
              log.phase = 'mask ' + i
              const mask = await input(i + '.gray', 1)
              await put(doc, 'mask', mask, guard, layer)
              compare(mask, await read(doc, 'mask', layer), 'mask')
            }
            guard()
            check(
              JSON.stringify(ids) === JSON.stringify(Array.from(doc.layers, (l) => l.id)) &&
                JSON.stringify(prior) === JSON.stringify(structure(doc).slice(1)),
              'stack changed'
            )
            log.layers.push(s.name)
            await publish()
          }
          guard()
          check(!doc.selection.bounds && doc.pathItems.length === 0, 'residue')
          commit = true
        } finally {
          await ctx.hostControl.resumeHistory(token, commit)
        }
        guard()
        log.phase = 'save'
        await verifyClips(doc)
        stamp = JSON.stringify(structure(doc))
        beforeSave = await read(doc, 'pixels')
        await doc.saveAs.psd(entry, { layers: true, embedColorProfile: true }, false)
        check(owns() && doc.saved && norm(doc.path) === norm(entry.nativePath), 'save')
      } finally {
        if (owned && owns() && (doc.name === spec.id || norm(doc.path) === norm(entry.nativePath)))
          await doc.closeWithoutSaving()
      }
      log.phase = 'reopen'
      check(active() && app.documents.length === 1, 'close')
      await app.open(entry)
      const copy = await extra(entry.name, entry.nativePath)
      try {
        check(copy.saved && JSON.stringify(structure(copy)) === stamp, 'reopened stack')
        await verifyClips(copy)
        compare(beforeSave, await read(copy, 'pixels'), 'reopened composite')
        for (let i = 0; i < spec.layers.length; i++)
          if (spec.layers[i].mask) {
            const layer = copy.layers[spec.layers.length - 1 - i]
            compare(await input(i + '.gray', 1), await read(copy, 'mask', layer), 'reopened mask')
          }
        log.reopened = true
      } finally {
        if (
          app.activeDocument.id === copy.id &&
          copy.id !== src.id &&
          copy.saved &&
          norm(copy.path) === norm(entry.nativePath)
        )
          await copy.closeWithoutSaving()
      }
      check(active() && app.documents.length === 1 && app.activeDocument.id === src.id, 'original')
      log.originalUnchanged = true
      log.status = 'passed'
      log.phase = 'done'
    },
    { commandName: 'PS Atelier · Isolated material test' }
  )
} catch (e) {
  log.status = 'failed'
  log.error = String(e)
  log.where = String(e.stack).slice(0, 230)
}
await publish()
