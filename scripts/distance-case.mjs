import { readResume } from './resume.mjs'
import { qaBundle } from './resume-probe.mjs'
import { sha } from '../adapters/edition.mjs'
import assert from 'node:assert/strict'

// Called locally by the owner of a pinned study. No path or tool input.
export async function distanceCase(bytes, pin, layer) {
  assert.ok(sha(bytes) === pin, 'STALE_REVISION')
  const { width, height, paths, source, map } = readResume(bytes)
  const hit = map.get(layer)
  assert.ok(hit && !hit.group.hidden && Number.isSafeInteger(layer) && layer > 0, 'INVALID_LAYER')
  const { entry: target, group } = hit
  return qaBundle(
    'soften',
    { width, height, paths: paths.length, source, target, group: group.id },
    { 'source.psd': bytes }
  )
}
export function verifyDistance(bytes, after, pin, layer) {
  assert.ok(sha(bytes) === pin, 'STALE_REVISION')
  const a = readResume(bytes),
    b = readResume(after)
  assert.deepEqual(a.paper, b.paper)
  assert.deepEqual(a.paths, b.paths)
  assert.deepEqual([a.width, a.height], [b.width, b.height])
  const frozen = (x) =>
    x.tree.map((g) => ({
      ...g,
      children: g.children.map((l) => (l.id === layer ? { name: l.name, id: l.id } : l)),
    }))
  assert.deepEqual(frozen(a), frozen(b))
  assert.ok(a.map.has(layer) && !a.map.get(layer).group.hidden)
  assert.notEqual(a.map.get(layer).entry.hash, b.map.get(layer).entry.hash)
  let changed = 0
  for (let i = 0; i < a.rgb.length; i += 3)
    if (a.rgb[i] !== b.rgb[i] || a.rgb[i + 1] !== b.rgb[i + 1] || a.rgb[i + 2] !== b.rgb[i + 2]) changed++
  assert.ok(changed > 0)
  return { changed, untouched: b.map.size - 1, paths: b.paths.length }
}
