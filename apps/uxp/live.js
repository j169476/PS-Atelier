// Shared by the paint panel and the offline study player. One evolving RGBA
// plane, sampled in arc length. Never write outside the planned footprint.
function liveNib(line, widths, rgb, bounds, mask) {
  const { left, top, right, bottom } = bounds
  const width = right - left,
    height = bottom - top
  const bytes = new Uint8Array(width * height * 4)
  const segments = []
  let length = 0
  for (let i = 1; i < line.length; i++) {
    const [x, y] = line[i - 1],
      dx = line[i][0] - x,
      dy = line[i][1] - y
    const d = Math.hypot(dx, dy)
    if (d > 0) {
      segments.push({ x, y, dx, dy, d, start: length })
      length += d
    }
  }
  if (!segments.length || length > 16384) throw Error('Invalid pen length')
  const count = Math.ceil(length * 3)
  let sample = 0,
    seg = 0,
    knot = 1
  function advance(progress) {
    while (sample <= Math.floor(progress * count) && sample <= count) {
      const t = sample++ / count,
        distance = t * length
      while (seg + 1 < segments.length && distance > segments[seg + 1].start) seg++
      while (knot + 1 < widths.length && t > widths[knot][0]) knot++
      const [a, r] = widths[knot - 1],
        [b, s] = widths[knot]
      const radius = (r + ((s - r) * (t - a)) / (b - a)) / 2
      if (radius <= 0) continue
      const p = segments[seg],
        f = (distance - p.start) / p.d
      const x = p.x + p.dx * f - left - 0.5,
        y = p.y + p.dy * f - top - 0.5
      const endX = Math.min(width - 1, Math.floor(x + radius + 0.5))
      const endY = Math.min(height - 1, Math.floor(y + radius + 0.5))
      for (let v = Math.max(0, Math.ceil(y - radius - 0.5)); v <= endY; v++)
        for (let u = Math.max(0, Math.ceil(x - radius - 0.5)); u <= endX; u++) {
          const j = v * width + u
          if (mask && !mask[j]) continue
          const alpha = Math.min(
            255,
            Math.round(255 * (radius + 0.5 - Math.sqrt((u - x) ** 2 + (v - y) ** 2)))
          )
          if (alpha <= bytes[j * 4 + 3]) continue
          bytes[j * 4] = rgb[0]
          bytes[j * 4 + 1] = rgb[1]
          bytes[j * 4 + 2] = rgb[2]
          bytes[j * 4 + 3] = alpha
        }
    }
    return bytes
  }
  return { advance, length }
}
// New Live layers only. The first strip replaces, subsequent strips
// append into disjoint rows within the same suspended history state.
async function liveWrite(doc, layer, bounds, bytes, guard) {
  const { left, top, right, bottom } = bounds
  const stride = 4 * (right - left),
    rows = Math.floor(8388608 / stride)
  if (rows < 1 || bytes.length !== stride * (bottom - top)) throw Error('INVALID_STRIP')
  for (let y = top; y < bottom; y += rows) {
    const end = Math.min(bottom, y + rows)
    const block = y === top && end === bottom ? bytes : bytes.slice((y - top) * stride, (end - top) * stride)
    await liveStrip(doc, layer, { left, right, top: y, bottom: end }, block, guard, y === top)
  }
}
async function liveStrip(doc, layer, bounds, bytes, guard, replace) {
  const { imaging } = require('photoshop')
  const { left, top, right, bottom } = bounds
  const imageData = await imaging.createImageDataFromBuffer(bytes, {
    width: right - left,
    height: bottom - top,
    components: 4,
    chunky: true,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1',
  })
  try {
    guard()
    await imaging.putPixels({
      documentID: doc.id,
      layerID: layer.id,
      imageData,
      replace,
      targetBounds: { left, top },
    })
  } finally {
    imageData.dispose()
  }
  guard()
}
async function liveFrame(doc, guard, delay) {
  guard()
  await require('photoshop').core.redrawDocument({ documentID: doc.id })
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
  guard()
}

// Only after the last group has been arranged in a newly created delivery document.
// Keep the checked master intact. A group cannot be a paint target.
function brushTarget(doc, id, name) {
  const layer = doc.layers[0]
  if (
    !layer ||
    layer.id !== id ||
    layer.name !== name ||
    layer.kind !== 'pixel' ||
    !layer.visible ||
    layer.locked ||
    layer.allLocked ||
    layer.pixelsLocked ||
    layer.transparentPixelsLocked ||
    layer.isBackgroundLayer ||
    layer.isClippingMask ||
    layer.opacity !== 100 ||
    doc.activeLayers.length !== 1 ||
    doc.activeLayers[0].id !== id ||
    doc.selection.bounds
  )
    throw Error('BRUSH_LAYER_UNAVAILABLE')
  return layer
}

async function prepareBrushLayer(doc, guard) {
  guard()
  const roots = Array.from(doc.layers, (l) => l.id)
  // A hidden guide group can redirect insertion into the first visible group.
  const index = Array.from(doc.layers).findIndex((l) => l.visible !== false)
  const parent = index >= 0 ? doc.layers[index] : null
  const children = parent?.kind === 'group' ? Array.from(parent.layers, (l) => l.id) : null
  const name = '手修 · 在此落笔'
  const target = await doc.createLayer({ name })
  guard()
  // Photoshop inserts above the selected child when the top folder is open.
  if (doc.layers[0].id !== target.id) {
    const folder = doc.layers[0]
    const group = doc.layers[index]
    if (
      !children ||
      doc.layers.length !== roots.length ||
      !roots.every((id, i) => doc.layers[i].id === id && (i >= index || doc.layers[i].visible === false)) ||
      folder.kind !== 'group' ||
      group.kind !== 'group' ||
      group.visible === false ||
      group.layers.length !== children.length + 1 ||
      group.layers[0]?.id !== target.id ||
      children.includes(target.id) ||
      !children.every((id, i) => group.layers[i + 1].id === id) ||
      doc.activeLayers.length !== 1 ||
      doc.activeLayers[0].id !== target.id ||
      roots.includes(target.id)
    )
      throw Error('BRUSH_LAYER_ORDER')
    await target.move(folder, require('photoshop').constants.ElementPlacement.PLACEBEFORE)
    guard()
    const restored = doc.layers[index + 1]
    if (
      restored?.id !== roots[index] ||
      restored.layers.length !== children.length ||
      !children.every((id, i) => restored.layers[i].id === id) ||
      roots.slice(0, index).some((id, i) => doc.layers[i + 1]?.visible !== false)
    )
      throw Error('BRUSH_LAYER_ORDER')
  }
  if (
    roots.includes(target.id) ||
    doc.layers.length !== roots.length + 1 ||
    !roots.every((id, i) => doc.layers[i + 1].id === id)
  )
    throw Error('BRUSH_LAYER_ORDER')
  brushTarget(doc, target.id, name)
  return { id: target.id, name }
}
