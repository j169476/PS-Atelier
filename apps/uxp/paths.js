// Run only in a guarded history suspension on a new, active pixel layer.
// The 25.9 add() return is unreliable. Bind by document and set difference,
// then confirm identity, name, shape and all pre-existing paths anew.
function pathSnapshot(doc) {
  // Some hosts expose mutable arrays. The baseline must never alias a later read.
  const point = (coordinates) => {
    const pair = Array.from(coordinates)
    if (pair.length !== 2 || !pair.every(Number.isFinite)) throw Error('PROTECTED')
    return pair
  }
  const paths = Array.from(doc.pathItems, (p) => {
    if (p.docId !== doc.id || !Number.isInteger(p.id) || p.kind !== 'normalPath') throw Error('PROTECTED')
    return {
      id: p.id,
      name: p.name,
      parts: Array.from(p.subPathItems, (s) => ({
        closed: s.closed,
        operation: s.operation,
        points: Array.from(s.pathPoints, (t) => ({
          kind: t.kind,
          anchor: point(t.anchor),
          incoming: point(t.rightDirection),
          outgoing: point(t.leftDirection),
        })),
      })),
    }
  })
  if (new Set(paths.map((p) => p.id)).size !== paths.length) throw Error('PROTECTED')
  return paths
}
function usePaths(doc, guard) {
  const { app, constants: C } = require('photoshop')
  const check = (v) => {
    if (!v) throw Error('PROTECTED')
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  guard()
  const original = pathSnapshot(doc)
  let final = original,
    used = false
  const unchanged = (commit) => check(same(pathSnapshot(doc), commit ? final : original))
  async function draw(name, parts, keep, rgb, stroke, deselect = false) {
    guard()
    check(
      !used &&
        typeof name === 'string' &&
        name.length <= 64 &&
        name.length > 0 &&
        !original.some((p) => p.name === name)
    )
    used = true
    unchanged(false)
    const data = parts.map((part) => {
      const s = new app.SubPathInfo()
      s.closed = part.closed
      s.operation = C.ShapeOperation.SHAPEXOR
      s.entireSubPath = part.points.map((pt) => {
        const p = new app.PathPointInfo()
        p.kind = pt.kind === 'smooth' ? C.PointKind.SMOOTHPOINT : C.PointKind.CORNERPOINT
        p.anchor = pt.anchor.slice()
        p.leftDirection = pt.outgoing.slice()
        p.rightDirection = pt.incoming.slice()
        return p
      })
      return s
    })
    const expected = parts.map((s) => ({
      closed: s.closed,
      operation: C.ShapeOperation.SHAPEXOR,
      points: s.points.map((p) => ({
        ...p,
        kind: p.kind === 'smooth' ? C.PointKind.SMOOTHPOINT : C.PointKind.CORNERPOINT,
      })),
    }))
    guard()
    doc.pathItems.add(name, data)
    guard()
    const current = pathSnapshot(doc)
    const added = current.filter((p) => !original.some((o) => o.id === p.id))
    check(added.length === 1 && added[0].name === name && same(added[0].parts, expected))
    const id = added[0].id
    check(
      same(
        current.filter((p) => p.id !== id),
        original
      )
    )
    function owned() {
      guard()
      check(same(pathSnapshot(doc), current))
      const matches = Array.from(doc.pathItems).filter((p) => p.id === id)
      check(matches.length === 1 && matches[0].docId === doc.id && matches[0].name === name)
      return matches[0]
    }
    if (stroke) await stroke(owned)
    else if (rgb) {
      check(parts.every((s) => s.closed))
      const color = new app.SolidColor()
      color.rgb.red = rgb[0]
      color.rgb.green = rgb[1]
      color.rgb.blue = rgb[2]
      await owned().fillPath(color, C.ColorBlendMode.NORMAL, 100, false, 0, true, true)
    }
    if (keep && deselect) await owned().deselect()
    if (keep) final = current
    else await owned().remove()
    guard()
    unchanged(true)
  }
  return { draw, unchanged }
}

// A native fill can trim transparent margins. Check every planned pixel
// against the independent parity mask and the full composite against alpha.
function verifyPathPixels(plane, raw, box, before, actual) {
  const { bounds: b, mask, rgb } = plane
  const width = b.right - b.left,
    stride = box.right - box.left
  let painted = 0
  const check = (ok) => {
    if (!ok) throw Error('PROTECTED')
  }
  check(
    before.length === 4194304 &&
      actual.length === before.length &&
      raw.length === stride * (box.bottom - box.top) * 4
  )
  for (let y = 0; y < 1024; y++)
    for (let x = 0; x < 1024; x++) {
      const i = (y * 1024 + x) * 4
      const inside = x >= b.left && x < b.right && y >= b.top && y < b.bottom
      const role = inside ? mask[(y - b.top) * width + x - b.left] : 0
      const j = (y - box.top) * stride * 4 + (x - box.left) * 4
      const alpha = x >= box.left && x < box.right && y >= box.top && y < box.bottom ? raw[j + 3] : 0
      if (role !== 2) check(alpha === role * 255)
      if (alpha === 0) {
        for (let k = 0; k < 4; k++) check(actual[i + k] === before[i + k])
        continue
      }
      painted++
      check(before[i + 3] === 255 && actual[i + 3] === 255)
      for (let k = 0; k < 3; k++) {
        const expected = (before[i + k] * (255 - alpha) + rgb[k] * alpha) / 255
        const tolerance = alpha === 255 ? 0 : 2
        check(Math.abs(actual[i + k] - expected) <= tolerance)
        check(Math.abs(raw[j + k] - rgb[k]) * alpha <= tolerance * 255)
      }
    }
  check(painted > 0)
  return painted
}
