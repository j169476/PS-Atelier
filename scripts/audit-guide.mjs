// Compare two separately saved, per-layer audited Live studies. Document and
// layer IDs may differ. Names, order and all independent inputs must agree.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { auditLive } from './audit-live.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'
import { runtime } from '../adapters/identity.mjs'

function coverage(mask, width, layer, foreground) {
  const { left, top, imageData: im } = layer
  for (let y = 0, p = 3; y < im.height; y++)
    for (let x = 0, i = (y + top) * width + left; x < im.width; x++, i++, p += 4) {
      if (foreground) {
        if (im.data[p] === 255 && mask[i]) mask[i] = 2
      } else if (im.data[p]) mask[i] = 1
    }
}
export function verifyGuidePair(a, b, group) {
  const { width, height } = a.audit
  assert.ok(b.audit.width === width && b.audit.height === height)
  const structure = (r) => r.audit.groups.map(({ name, count, hidden }) => ({ name, count, hidden }))
  const groups = structure(a)
  assert.deepEqual(structure(b), groups)
  const target = groups.findIndex((g) => g.name === group)
  assert.ok(target >= 0 && !groups[target].hidden && groups.length > 1)
  const mask = new Uint8Array(width * height)
  const changedLayers = []
  let index = 0,
    independent = 0,
    guide,
    protectedPaths = 0
  for (const [k, g] of groups.entries()) {
    for (let j = 0; j < g.count; j++, index++) {
      const first = a.recipe[index],
        second = b.recipe[index]
      const l = a.audit.layers[index],
        r = b.audit.layers[index]
      assert.equal(l.name, r.name)
      if (k === target) {
        if (l.sha256 !== r.sha256) changedLayers.push(l.name)
        if (first.part || second.part) {
          const input = ({ part, input, bounds, digest, ...rest }) => rest
          assert.deepEqual(input(first), input(second))
          assert.ok(first.ink && second.ink && !guide, 'Expected one ink-v1 guide')
          const from = first.part.points,
            to = second.part.points
          assert.equal(from.length, to.length)
          assert.deepEqual(from[0], to[0], 'Root or initial direction drifted')
          assert.notDeepEqual(from, to)
          guide = { name: l.name, from: from.map((q) => q.anchor), to: to.map((q) => q.anchor) }
        }
        for (const study of [a, b]) coverage(mask, width, study.document.children[k + 1].children[j], false)
      } else {
        assert.deepEqual(first, second, 'Independent recipe changed at ' + l.name)
        assert.equal(l.sha256, r.sha256, 'Independent layer changed at ' + l.name)
        independent++
        if (first.part) protectedPaths++
        if (k > target && !g.hidden) coverage(mask, width, a.document.children[k + 1].children[j], true)
      }
    }
  }
  assert.ok(guide && independent && changedLayers.includes(guide.name))
  const paths = (r) =>
    r.document.imageResources.savedPaths
      .filter((p) => p.name !== guide.name)
      .map((p) => ({ name: p.name, paths: p.paths }))
  assert.deepEqual(paths(a), paths(b))
  assert.equal(paths(a).length, protectedPaths)
  const src = a.document.imageData.data,
    dst = b.document.imageData.data
  let affected = 0,
    occluded = 0,
    changed = 0,
    left = width,
    top = height,
    right = 0,
    bottom = 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 2) occluded++
    if (mask[i] === 1) affected++
    const j = i * 4
    if (
      src[j] === dst[j] &&
      src[j + 1] === dst[j + 1] &&
      src[j + 2] === dst[j + 2] &&
      src[j + 3] === dst[j + 3]
    )
      continue
    const x = i % width,
      y = Math.floor(i / width)
    if (mask[i] !== 1) throw Error('GUIDE_SPILL at ' + x + ',' + y)
    changed++
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + 1)
    bottom = Math.max(bottom, y + 1)
  }
  assert.ok(changed > 0)
  // Also catch a wrong composite inside otherwise permitted coverage.
  for (const study of [a, b]) {
    const stack = study.document.children.slice(1).flatMap((g) => (g.hidden ? [] : g.children))
    const expected = renderGuideCrop(stack, { left: 0, top: 0, right: width, bottom: height })
    assert.ok(Buffer.from(expected).equals(Buffer.from(study.document.imageData.data)), 'GUIDE_COMPOSITE')
  }
  return {
    width,
    height,
    sources: [a.audit.psd, b.audit.psd],
    group,
    guide,
    independent,
    protectedPaths,
    changedLayers,
    affected,
    occluded,
    changed,
    bounds: { left, top, right, bottom },
  }
}

export async function auditGuide(labelA, idA, labelB, idB, group) {
  const load = (label, id) => auditLive(label, id, { includeLayers: true, forExport: true })
  const a = await load(labelA, idA),
    b = await load(labelB, idB)
  const report = verifyGuidePair(a, b, group)
  return { a, b, report }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [labelA, idA, labelB, idB, group] = process.argv.slice(2)
  const { a, b, report } = await auditGuide(labelA, idA, labelB, idB, group)
  const dir = join(runtime, 'guide-' + idA + '-' + idB)
  await mkdir(dir)
  for (const [name, data] of [
    ['first.png', a.preview],
    ['second.png', b.preview],
    ['proof.json', JSON.stringify(report, null, 2)],
  ])
    await writeFile(join(dir, name), data, { flag: 'wx' })
  console.log(dir, report)
}
