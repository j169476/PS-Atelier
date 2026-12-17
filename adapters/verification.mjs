import { ensure } from '../core/contracts.mjs'

// Convert bounded ag-psd data to document-space planes. Do not expose
// filenames, embedded document data, layer labels or raw bytes as metadata.
export function verificationFrame(doc) {
  const { width, height } = doc
  ensure(doc.bitsPerChannel === 8 && doc.colorMode === 3 && !doc.linkedFiles?.length && !doc.artboards)
  function image(item, mask = false) {
    const { left, top, right, bottom, imageData } = item
    ensure(imageData?.width === right - left && imageData?.height === bottom - top)
    return { left, top, right, bottom, data: imageData.data, ...(mask ? { outside: item.defaultColor } : {}) }
  }
  const composite = image({ ...doc, left: 0, top: 0, right: width, bottom: height })
  const layers = (doc.children ?? []).map((l) => {
    ensure(
      !l.placedLayer &&
        !l.children &&
        !l.effects &&
        !l.adjustment &&
        !l.vectorMask &&
        !l.realMask &&
        !l.artboard
    )
    const { left, top, right, bottom, mask } = l
    const shape = mask
      ? [
          mask.defaultColor,
          mask.disabled,
          mask.positionRelativeToLayer,
          mask.userMaskDensity,
          mask.userMaskFeather,
          mask.fromVectorData,
        ]
      : null
    const pixels = right === left && bottom === top ? null : image(l)
    return {
      signature: JSON.stringify([
        l.id,
        l.name,
        left,
        top,
        right,
        bottom,
        l.hidden,
        l.opacity,
        l.blendMode,
        l.clipping,
        l.protected,
        l.transparencyProtected,
        l.text,
        shape,
      ]),
      paper:
        l.nameSource === 'bgnd' &&
        !l.hidden &&
        !l.clipping &&
        !mask &&
        l.opacity === 1 &&
        l.blendMode === 'normal' &&
        !l.text,
      pixels,
      mask: mask ? image(mask, true) : null,
    }
  })
  // Photoshop omits the layer table on a blank, white, background-only PSD.
  if (!layers.length) {
    ensure(doc.channels === 3 && composite.data.every((n) => n === 255))
    layers.push({ implicit: true, paper: true, signature: 'paper', pixels: composite })
  }
  const paths = (doc.imageResources?.savedPaths ?? []).map((p) =>
    JSON.stringify([p.name, p.paths, p.fillStartsWithAllPixels])
  )
  return { width, height, composite, layers, paths }
}
