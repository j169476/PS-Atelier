function guard(doc, layer) {
  check(app.documents.length === 1 && app.activeDocument.id === doc.id, 'Wrong document')
  check(!layer || (doc.activeLayers.length === 1 && doc.activeLayers[0].id === layer.id), 'Wrong layer')
}
async function put(doc, layer, data, width, height, left, top) {
  guard(doc, layer)
  const imageData = await imaging.createImageDataFromBuffer(data, {
    width,
    height,
    components: 4,
    chunky: true,
    colorSpace: 'RGB',
    colorProfile: profile,
  })
  try {
    await imaging.putPixels({
      documentID: doc.id,
      layerID: layer.id,
      imageData,
      replace: true,
      targetBounds: { left, top },
    })
  } finally {
    imageData.dispose()
  }
}
async function read(doc, name, layer, sourceBounds, targetSize) {
  guard(doc)
  const request = {
    documentID: doc.id,
    colorSpace: 'RGB',
    colorProfile: profile,
    componentSize: 8,
    applyAlpha: false,
  }
  if (layer) request.layerID = layer.id
  if (sourceBounds) request.sourceBounds = sourceBounds
  if (targetSize) request.targetSize = targetSize
  const result = await imaging.getPixels(request)
  const data = result.imageData
  try {
    const record = { request, sourceBounds: result.sourceBounds, level: result.level }
    log.reads[name] = record
    if (!data) {
      record.empty = true
      return
    }
    const bytes = await data.getData({ chunky: true })
    Object.assign(record, {
      width: data.width,
      height: data.height,
      components: data.components,
      profile: data.colorProfile,
      bytes: bytes.byteLength,
    })
    if (!bytes.byteLength) {
      record.empty = true
      return
    }
    const file = await folder.createFile(name + '.bin', { overwrite: false })
    await file.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
      format: uxp.storage.formats.binary,
    })
    return bytes
  } finally {
    if (data) data.dispose()
  }
}
function pattern(width, height, color) {
  const a = new Uint8Array(width * height * 4)
  for (let i = 0; i < a.length; i += 4) a.set(color, i)
  return a
}
function gridPixels() {
  const a = new Uint8Array(1024 * 1024 * 4)
  function rect(left, top, w, h, rgba) {
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) a.set(rgba, (y * 1024 + x) * 4)
  }
  const light = [227, 233, 237, 255],
    dark = [77, 110, 127, 255]
  for (let p = 0; p < 1024; p += 64) {
    rect(p, 0, 1, 1024, light)
    rect(0, p, 1024, 1, light)
  }
  rect(511, 0, 2, 1024, dark)
  rect(0, 511, 1024, 2, dark)
  for (const [x, y] of [
    [8, 8],
    [1000, 8],
    [8, 1000],
    [1000, 1000],
    [504, 504],
  ])
    rect(x, y, 16, 16, [20, 132, 156, 255])
  return a
}
