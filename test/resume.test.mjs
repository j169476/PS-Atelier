import test from 'node:test'
import assert from 'node:assert/strict'
import { sha } from '../adapters/edition.mjs'
import { bindResume, confirmResume } from '../scripts/resume.mjs'
const rect = (x, w = 1) => ({ left: x, right: x + w, top: 0, bottom: 1 })
function sample() {
  const mark = { id: 2, hash: sha(Buffer.from([1, 0, 0, 255])), bounds: rect(0) }
  const data = Buffer.from([7, 1, 0, 255])
  const entry = { id: 3, hash: sha(data), bounds: rect(1) }
  const group = { id: 1, hidden: false, children: [entry, mark] }
  const map = new Map([
    [2, { group, entry: mark, data: Buffer.from([1, 0, 0, 255]) }],
    [3, { group, entry, data }],
  ])
  const base = {
    source: 'first',
    width: 64,
    height: 64,
    map,
    tree: [group],
    paths: [],
    paper: [0, 'BG'],
    rgb: Buffer.alloc(12288),
  }
  const request = {
    expected: 'first',
    mark,
    frozen: [rect(0)],
    patches: [{ id: 3, previous: entry.hash, bounds: rect(2), data, region: rect(1, 2) }],
  }
  return { base, request }
}
test('moved pixels keep their digest while changing position, preserve independent marks and paths', () => {
  const { base, request } = sample()
  const plan = bindResume(base, request)
  const after = structuredClone(base)
  after.map.get(3).entry.bounds = rect(2)
  after.source = 'second'
  after.rgb[3] = 4
  assert.equal(confirmResume(base, after, plan).changed, 1)
  after.rgb[0] = 1
  assert.throws(() => confirmResume(base, after, plan), /COMPOSITE_SPILL/)
  after.rgb[0] = 0
  after.map.get(2).data[1] = 7
  assert.throws(() => confirmResume(base, after, plan))
})
test('refuse stale sources, changed dependencies, hidden or frozen edits and empty operations before building', () => {
  const { base, request: r } = sample()
  assert.throws(() => bindResume(base, { ...r, expected: 'old' }), /STALE_REVISION/)
  for (const patch of [
    { previous: 'old' },
    { id: 2 },
    { bounds: rect(1) },
    { region: rect(1) },
    { bounds: rect(0), region: rect(0, 3) },
  ]) {
    assert.throws(() => bindResume(base, { ...r, patches: [{ ...r.patches[0], ...patch }] }))
  }
  base.tree[0].hidden = true
  assert.throws(() => bindResume(base, r))
})
