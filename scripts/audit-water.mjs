// Consumes two independently audited Live studies. The receiver is the
// rectangle below line. Foreground layers above it are never sampled.
import assert from 'node:assert/strict'
import { auditLive } from './audit-live.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'
import { waterKernel } from '../core/drawing/water.mjs'

export function waterPlate(study, { line, sunX, reflection, crests }) {
  const { width, height } = study.audit
  assert.ok(Number.isInteger(line) && line > 0 && line < height)
  const list = study.document.children.slice(1)
  const at = list.findIndex((g) => g.name === reflection)
  assert.ok(at > 0 && reflection !== crests && list[at + 1]?.name === crests)
  const passes = list.slice(at, at + 2)
  assert.ok(passes.every((g) => !g.hidden && g.children.length === 1))
  const visible = (g) => (g.hidden ? [] : g.children)
  const floor = list.slice(0, at).flatMap(visible),
    foreground = list.slice(at + 2).flatMap(visible)
  const base = renderGuideCrop(floor, { left: 0, top: 0, right: width, bottom: height })
  const source = base.subarray(0, line * width * 4),
    rows = height - line
  const sample = waterKernel().prepare({ width, height: line, rows, source, sunX })
  const compose = ({ reflection, crests }) =>
    renderGuideCrop(
      [
        ...[reflection, crests].map((data) => ({
          left: 0,
          top: line,
          imageData: { width, height: rows, data },
        })),
        ...foreground,
      ],
      { left: 0, top: 0, right: width, bottom: height },
      base
    )
  function checkPose({ x, y }) {
    const generated = sample({ x, y })
    for (const [k, pass] of passes.entries()) {
      const l = pass.children[0],
        im = l.imageData
      assert.ok(
        l.top >= line && l.left >= 0 && l.left + im.width <= width && l.top + im.height <= height,
        'WATER_SPILL'
      )
      const out = new Uint8Array(width * rows * 4)
      for (let y = 0, i = 0; y < im.height; y++)
        for (let x = 0, p = ((y + l.top - line) * width + l.left) * 4; x < im.width; x++, i += 4, p += 4)
          if (im.data[i + 3]) out.set(im.data.subarray(i, i + 4), p)
      const expected = k ? generated.crests : generated.reflection
      assert.ok(Buffer.from(expected).equals(out), 'WATER_PASS ' + pass.name)
    }
    assert.ok(
      Buffer.from(compose(generated)).equals(Buffer.from(study.document.imageData.data)),
      'WATER_COMPOSITE'
    )
  }
  return { base, foreground, sample, compose, checkPose }
}

export function verifyWaterPair(a, b, config) {
  const { width, height } = a.audit
  const { line, reflection, crests, first, second } = config
  for (const origin of [first, second]) assert.deepEqual(Object.keys(origin).sort(), ['x', 'y'])
  assert.ok(width === b.audit.width && height === b.audit.height)
  assert.ok(first.x !== second.x || first.y !== second.y)
  const structure = (s) => s.audit.groups.map(({ name, count, hidden }) => ({ name, count, hidden }))
  assert.deepEqual(structure(a), structure(b))
  const paths = (s) =>
    (s.document.imageResources?.savedPaths ?? []).map(({ name, paths }) => ({ name, paths }))
  assert.deepEqual(paths(a), paths(b))
  const changedLayers = []
  let i = 0
  for (const group of a.audit.groups)
    for (let j = 0; j < group.count; j++, i++) {
      const l = a.audit.layers[i],
        r = b.audit.layers[i]
      assert.equal(l.name, r.name)
      if ([reflection, crests].includes(group.name)) {
        assert.ok(!a.recipe[i].part && !b.recipe[i].part && l.sha256 !== r.sha256)
        changedLayers.push(l.name)
      } else {
        assert.deepEqual(a.recipe[i], b.recipe[i], 'Independent recipe changed at ' + l.name)
        assert.equal(l.sha256, r.sha256, 'Independent layer changed at ' + l.name)
      }
    }
  assert.equal(changedLayers.length, 2)
  const plate = waterPlate(a, config)
  plate.checkPose(first)
  waterPlate(b, config).checkPose(second)
  const mask = new Uint8Array(width * (height - line))
  for (const { top, left, imageData: im } of plate.foreground)
    for (let y = Math.max(0, line - top); y < im.height; y++)
      for (let x = 0; x < im.width; x++) {
        if (im.data[(y * im.width + x) * 4 + 3] === 255) mask[(y + top - line) * width + x + left] = 1
      }
  const src = a.document.imageData.data,
    dst = b.document.imageData.data
  let changed = 0,
    occluded = 0
  for (let n = 0, p = 0; n < width * height; n++, p += 4) {
    const blocked = !!mask[n - width * line]
    if (blocked) occluded++
    if (
      src[p] === dst[p] &&
      src[p + 1] === dst[p + 1] &&
      src[p + 2] === dst[p + 2] &&
      src[p + 3] === dst[p + 3]
    )
      continue
    assert.ok(n >= width * line && !blocked, 'WATER_SPILL')
    changed++
  }
  assert.ok(changed > 0)
  return {
    width,
    height,
    sources: [a.audit.psd, b.audit.psd],
    config,
    changedLayers,
    independent: i - 2,
    changed,
    occluded,
    above: width * line,
  }
}
export async function auditWater(labelA, idA, labelB, idB, config) {
  const load = (label, id) => auditLive(label, id, { includeLayers: true, forExport: true })
  const a = await load(labelA, idA),
    b = await load(labelB, idB)
  return { a, b, report: verifyWaterPair(a, b, config) }
}
