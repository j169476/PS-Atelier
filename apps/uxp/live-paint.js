// Only the local operator enables this. No new wire flags, permissions or targets.
const liveToggle = document.getElementById('live')
liveToggle.style.display = 'flex'
liveToggle.checked = config.live
async function previewStroke(doc, layer, op, plane, guard, deadline) {
  if (!plane.outline && !plane.brush) return
  const parts = plane.brush ? plane.parts : geometry.transform([op.center]).parts
  const line = geometry.flatten(parts, 1 / 16)[0]
  const widths = plane.outline
    ? op.widths
    : plane.brush.pressure && plane.brush.preset === 'pressure-round'
      ? [
          [0, 0],
          [0.5, 32],
          [1, 0],
        ]
      : [
          [0, 32],
          [1, 32],
        ]
  const pen = liveNib(line, widths, plane.rgb, plane.bounds, plane.mask)
  const frames = Math.min(16, Math.ceil(pen.length / 12))
  // Never extend a lease for presentation. Skip ahead under load.
  const end = Math.min(deadline - 1500, Date.now() + 900)
  let drew = false
  for (let i = 1; i < frames && Date.now() < end; i++) {
    await liveWrite(doc, layer, plane.bounds, pen.advance(i / frames), guard)
    drew = true
    await liveFrame(doc, guard, 35)
  }
  if (drew) {
    // Clear the provisional pixels on this new layer before the native pass.
    await liveWrite(doc, layer, plane.bounds, new Uint8Array(plane.mask.length * 4), guard)
    const b = layer.boundsNoEffects
    if (b && b.right > b.left && b.bottom > b.top) throw Error('PROTECTED')
  }
}
