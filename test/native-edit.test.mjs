import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { writePsdBuffer } from 'ag-psd'
import { nativeEdit, nativeOps, planNative, verifyNative } from '../adapters/native-edit.mjs'

const p = {
  type: 'paint',
  name: 'Add',
  points: [
    [2, 5],
    [6, 3],
  ],
  size: 6,
  color: [18, 43, 159],
}
const copy = { type: 'duplicate', source: 'Light', name: 'Glow', opacity: 65, dx: 12, feather: 3 }
const group = { type: 'group', name: 'Group' }
const base = { id: 1, name: 'Light' }
const layer = { id: 2, name: p.name }
function psd(children = [base], width = 16, height = 16) {
  const imageData = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }
  return writePsdBuffer({
    width,
    height,
    children: children.map((l) => (l.children ? l : { imageData, ...l })),
  })
}
const host = {
  host: '25.9.0',
  originalsIntact: true,
  restored: true,
  undo: true,
  redo: true,
  reopened: true,
  results: [{ id: 2, type: 'paint', name: p.name, pixels: 4 }],
}
test('only bounded, typed native batches with exact source identities', () => {
  const pre = { type: 'preset', name: 'Mark', index: 1, points: p.points, revision: 'a'.repeat(64) }
  const ops = nativeOps.parse([
    p,
    copy,
    pre,
    { type: 'smudge', source: 'Light', name: 'Drag', points: p.points },
    group,
  ])
  assert.equal(ops[1].dy, 0)
  assert.equal(ops[2].pressure, false)
  assert.match(JSON.stringify(z.toJSONSchema(nativeOps)), /smartBlur/)
  for (const invalid of [
    [],
    [p, p],
    [group],
    [p, group, copy],
    [{ ...p, size: undefined }],
    [{ ...p, file: 'bad' }],
    [{ ...pre, index: -1 }],
    [{ ...pre, revision: 'stale' }],
    [{ ...pre, over: { size: 49 } }],
    [{ ...copy, opacity: 101 }],
    [{ ...copy, feather: -1 }],
    [{ ...p, points: Array(129).fill([2, 2]) }],
    Array.from({ length: 17 }, (_, i) => ({ ...p, name: 'Test' + i })),
  ])
    assert.equal(nativeOps.safeParse(invalid).success, false)
  assert.throws(() => planNative(psd(), [{ ...p, name: 'Light' }]), /NAME_CONFLICT/)
  assert.throws(() => planNative(psd([base, { id: 3, name: 'Light' }]), [copy]), /AMBIGUOUS_LAYER/)
})
test('reject unsupported files, oversize canvases and giant footprints before invoking Photoshop', () => {
  assert.throws(() => planNative(Buffer.alloc(27), [p]), /UNSUPPORTED_PSD/)
  const huge = psd()
  huge.writeUInt32BE(8193, 18)
  assert.throws(() => planNative(huge, [p]), /CANVAS_BUDGET/)
  assert.throws(
    () =>
      planNative(psd(), [
        {
          ...p,
          points: [
            [1, 2],
            [16, 15],
          ],
        },
      ]),
    /OUTSIDE_CANVAS/
  )
  assert.throws(
    () =>
      planNative(psd(), [
        {
          ...p,
          points: [
            [1, 2],
            [1, 2],
          ],
        },
      ]),
    /STROKE_BUDGET/
  )
  assert.throws(
    () =>
      planNative(psd([base], 1200, 1200), [
        {
          ...p,
          points: [
            [1, 2],
            [1198, 1199],
          ],
        },
      ]),
    /STROKE_BUDGET/
  )
})
test('derive mask reuse only from saved layers and earlier typed duplicate requests', () => {
  const next = { ...copy, name: 'Outer', source: copy.name }
  const fresh = planNative(psd(), [copy, next])
  assert.equal(fresh.spec.ops[0].reuseMask, undefined)
  assert.equal(fresh.spec.ops[1].reuseMask, true)
  const imageData = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }
  const masked = psd([{ ...base, mask: { left: 0, top: 0, right: 2, bottom: 2, imageData } }])
  assert.equal(planNative(masked, [copy]).spec.ops[0].reuseMask, true)
  assert.equal(nativeOps.safeParse([{ ...copy, reuseMask: true }]).success, false)
})
test('require undo, redo, reopen, original documents and original tool before publication', () => {
  const plan = planNative(psd(), [p])
  const bytes = psd([base, layer])
  const proof = verifyNative(plan, bytes, host)
  assert.equal(verifyNative(plan, bytes, { ...host, host: '28.0.0' }).host, '28.0.0')
  assert.throws(() => verifyNative(plan, bytes, { ...host, host: '27.0.0' }), /HOST_UNVERIFIED/)
  assert.equal(proof.before, 1)
  assert.equal(proof.after, 2)
  assert.notEqual(proof.outputSha, proof.sourceSha)
  for (const key of ['undo', 'redo', 'reopened', 'originalsIntact', 'restored'])
    assert.throws(() => verifyNative(plan, bytes, { ...host, [key]: false }), /HOST_UNVERIFIED/)
  assert.throws(
    () => verifyNative(plan, bytes, { ...host, results: [{ ...host.results[0], pixels: 0 }] }),
    /REOPEN_DRIFT/
  )
  assert.throws(() => verifyNative(plan, psd([{ ...base, opacity: 0.8 }, layer]), host), /STACK_DRIFT/)
  assert.throws(() => verifyNative(plan, psd([base, { ...layer, hidden: true }]), host), /LAYER_DRIFT/)
})
test('reject nominal duplicates with missing masks and noneditable effects', () => {
  for (const [op, error] of [
    [copy, /MASK_DRIFT/],
    [{ type: 'smartBlur', name: 'Soft', source: 'Light', radius: 3 }, /FILTER_DRIFT/],
    [{ type: 'brightness', name: 'Tone', brightness: 6, contrast: -4 }, /ADJUSTMENT_DRIFT/],
  ]) {
    const plan = planNative(psd(), [op])
    const output = psd([base, { name: op.name, id: 2, opacity: (op.opacity || 100) / 100 }])
    assert.throws(
      () => verifyNative(plan, output, { ...host, results: [{ id: 2, name: op.name, type: op.type }] }),
      error
    )
  }
})
test('reject same-file and existing-output requests before launching the native service', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'atelier-native-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.psd')
  const bytes = psd()
  await writeFile(file, bytes, { flag: 'wx' })
  await assert.rejects(nativeEdit(file, file, [p]), /OUTPUT_EXISTS/)
  await assert.rejects(nativeEdit('sample.psd', file, [p]), /INVALID_FILE/)
  assert.deepEqual(await readFile(file), bytes)
})
