// Shared by the single-use script and the paired panel. Neither changes the document.
// PS 25.9 can select mip level 3 for a one-pixel source, even on a
// whole-layer read. A 2x2 target forces level 0. Accept only four identical
// samples of exactly that one document pixel, with no coordinate drift.
function exactSample(result, bounds, bytes) {
  const im = result.imageData
  const n = im.components
  if (
    result.level !== 0 ||
    im.width !== 2 ||
    im.height !== 2 ||
    ![3, 4].includes(n) ||
    bytes.length !== n * 4 ||
    bounds.right !== bounds.left + 1 ||
    bounds.bottom !== bounds.top + 1 ||
    !['left', 'right', 'top', 'bottom'].every((k) => result.sourceBounds?.[k] === bounds[k])
  )
    throw Error('UNVERIFIED')
  for (let i = n; i < bytes.length; i++) if (bytes[i] !== bytes[i % n]) throw Error('UNVERIFIED')
  return bytes.slice(0, n)
}
async function readPhotoshop(request, receivePixels) {
  const { app, imaging } = require('photoshop')
  const uxp = require('uxp')
  const output = { id: request.id, host: uxp.host.version }
  function box(b) {
    return b && { left: b.left, top: b.top, right: b.right, bottom: b.bottom }
  }
  function assertRead(pass, code) {
    if (!pass) throw new Error(code || 'UNVERIFIED')
  }
  function identity(d) {
    assertRead(
      (request.owned?.added?.length ? !d.saved : d.saved) &&
        String(d.path).replace(/\\/g, '/') === request.target,
      'STALE_BINDING'
    )
    assertRead(
      d.width === 1024 &&
        d.height === 1024 &&
        d.artboards?.length === 0 &&
        d.bitsPerChannel === 'bitDepth8' &&
        d.mode === 'RGBColorMode' &&
        d.colorProfileName === 'sRGB IEC61966-2.1'
    )
    const version = d.activeHistoryState.id
    if (request.owned) {
      assertRead(d.id === request.owned.id, 'STALE_BINDING')
      assertRead(String(version) === request.owned.version, 'STALE_REVISION')
    }
    assertRead(Number.isInteger(version) && Number.isInteger(d.id))
    return { key: request.instance + ':' + d.id, version: String(version) }
  }
  function describe(d) {
    const stamp = identity(d)
    const selected = Array.from(d.activeLayers).map((l) => l.id)
    const layers = Array.from(d.layers).map((l) => {
      const bounds = box(l.boundsNoEffects)
      return {
        key: String(l.id),
        parent: null,
        name: l.name,
        kind: ['pixel', 'text'].includes(l.kind) ? l.kind : 'other',
        bounds: bounds && bounds.right > bounds.left && bounds.bottom > bounds.top ? bounds : null,
        visible: l.visible,
        selected: selected.includes(l.id),
        opacity: l.opacity,
        locks: {
          all: l.allLocked,
          pixels: l.pixelsLocked,
          position: l.positionLocked,
          alpha: l.transparentPixelsLocked,
        },
      }
    })
    const work = request.owned
    assertRead(
      layers.length ===
        (work?.origin === 'new' ? 1 : 18) + (work?.restoredLayers ?? 0) + (work?.added?.length ?? 0)
    )
    return {
      ...stamp,
      ...(work
        ? {
            work: {
              key: work.key,
              origin: work.origin,
              paths: d.pathItems.length,
              ...(work.restoredLayers ? { restoredLayers: work.restoredLayers } : {}),
              ...(work.added ? { active: app.activeDocument.id === d.id, batches: work.added.length } : {}),
            },
          }
        : {}),
      name: d.name,
      width: d.width,
      height: d.height,
      depth: 8,
      mode: 'RGB',
      profile: d.colorProfileName,
      channels: Array.from(d.channels).map((c) => c.name),
      activeChannels: Array.from(d.activeChannels).map((c) => c.name),
      selection: box(d.selection.bounds) || null,
      layers,
    }
  }
  async function read(d) {
    const { key, version } = identity(d)
    assertRead(key === request.key, 'STALE_BINDING')
    assertRead(version === request.version, 'STALE_REVISION')
    const sourceBounds = request.bounds
    let clipped = sourceBounds
    const options = {
      documentID: d.id,
      sourceBounds,
      componentSize: 8,
      colorSpace: 'RGB',
      colorProfile: 'sRGB IEC61966-2.1',
      applyAlpha: false,
    }
    const frame = { documentKey: key, version, layerKey: request.layer }
    if (request.layer !== null) {
      const layer = Array.from(d.layers).find((l) => String(l.id) === request.layer)
      assertRead(layer && layer.kind === 'pixel', 'INVALID_LAYER')
      options.layerID = layer.id
      const b = box(layer.boundsNoEffects)
      if (
        b &&
        (b.right <= b.left ||
          b.bottom <= b.top ||
          b.right <= sourceBounds.left ||
          b.left >= sourceBounds.right ||
          b.top >= sourceBounds.bottom ||
          b.bottom <= sourceBounds.top)
      ) {
        return { ...frame, sourceBounds: null, empty: true }
      }
      if (b)
        clipped = {
          left: Math.max(b.left, sourceBounds.left),
          top: Math.max(b.top, sourceBounds.top),
          right: Math.min(b.right, sourceBounds.right),
          bottom: Math.min(b.bottom, sourceBounds.bottom),
        }
    }
    const single = clipped.right - clipped.left === 1 && clipped.bottom - clipped.top === 1
    if (single) {
      options.sourceBounds = clipped
      options.targetSize = { width: 2, height: 2 }
    }
    const result = await imaging.getPixels(options)
    const data = result.imageData
    try {
      assertRead(data && result.level === 0 && data.colorProfile === options.colorProfile)
      const bytes = await data.getData({ chunky: true })
      assertRead(identity(d).version === version, 'STALE_REVISION')
      await receivePixels(single ? exactSample(result, clipped, bytes) : bytes)
      return {
        ...frame,
        level: result.level,
        sourceBounds: box(result.sourceBounds),
        width: single ? 1 : data.width,
        height: single ? 1 : data.height,
        components: data.components,
      }
    } finally {
      if (data) data.dispose()
    }
  }
  try {
    assertRead(photoshopVersions.includes(output.host))
    const docs = Array.from(app.documents).filter(
      (d) =>
        d.name === (request.owned?.name ?? 'A0-manual.psd') &&
        String(d.path).replace(/\\/g, '/') === request.target
    )
    assertRead(docs.length <= 1)
    if (request.bounds) {
      assertRead(docs.length === 1, 'STALE_BINDING')
      output.frame = await read(docs[0])
    } else output.docs = docs.map(describe)
  } catch (e) {
    output.error = ['STALE_BINDING', 'STALE_REVISION', 'INVALID_LAYER'].includes(e.message)
      ? e.message
      : 'UNVERIFIED'
  }

  return output
}
