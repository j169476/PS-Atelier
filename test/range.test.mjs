import assert from 'node:assert/strict'
import test from 'node:test'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { readFile } from 'node:fs/promises'
import { toNative16, toFull16, boardCrop, previewRGB } from '../core/drawing/range.mjs'
import { timing, verifyHeader, auditRange } from '../scripts/audit-range.mjs'
import { rangeFixtures } from '../core/drawing/range-fixtures.mjs'

const fx = rangeFixtures()
test('the complete reduced range survives expansion, including the half step', () => {
  for (let v = 0; v <= 32768; v++) assert.equal(toNative16(toFull16(v)), v)
  assert.equal(toFull16(16384), 32768)
  assert.equal(toFull16(16385), 32769)
  assert.deepEqual([0, 1, 2, 3, 65534, 65535].map(toNative16), [0, 1, 1, 2, 32767, 32768])
})
test('full range conversion matches measured integer bins and never wraps', () => {
  let previous = -1,
    changed = 0
  for (let v = 0; v < 65536; v++) {
    const n = toNative16(v),
      e = toFull16(n) - v
    assert.equal(n, (v + 1) >> 1)
    assert.ok(n >= previous && Math.abs(e) <= 1)
    if (e) changed++
    previous = n
  }
  assert.equal(changed, 32767)
  for (const v of [-1, 65536, 1.5, '1', null, NaN]) assert.throws(() => toNative16(v))
  assert.throws(() => toFull16(32769))
})
test('both 16-bit profiles use an identical test pattern, native alpha and separate full-range ramp', () => {
  const [a, b, c] = fx.chart('mixed')
  assert.deepEqual(fx.chart('depth'), [a, b, c])
  assert.ok(!a.full && b.full && c.n === 4)
  assert.equal(b.data.at(-1), 65535)
  assert.equal(a.data.at(-1), 32768)
  assert.deepEqual(
    [0, 132, 264, 396].map((x) => c.data[x * 4 + 3]),
    [4096, 8192, 16384, 32768]
  )
  assert.equal(fx.chart('wide')[0].data.BYTES_PER_ELEMENT, 1)
  assert.throws(() => fx.setup('anything'))
})
test('proof converts before clamping and rejects invalid component values', () => {
  assert.deepEqual(previewRGB(0, 0, 0, true), [0, 0, 0])
  assert.deepEqual(previewRGB(1, 1, 1, true), [255, 255, 255])
  assert.deepEqual(previewRGB(0.5, 0, 0, false), [128, 0, 0])
  assert.deepEqual(previewRGB(0.5, 0, 0, true), [150, 0, 0])
  assert.deepEqual(previewRGB(0, 1, 0, true), [0, 255, 0])
  assert.throws(() => previewRGB(1, NaN, 0, true))
})
test('local and document coordinates round-trip without using the transient canvas dimensions', () => {
  const b = fx.rect(400, 48, 256, 192)
  for (const { b: r } of fx.marks(256, 192)) {
    const q = boardCrop(b, r)
    assert.deepEqual(boardCrop(b, q, true), r)
    assert.equal(q.left, r.left + 400)
    assert.equal(q.top, r.top + 48)
  }
  assert.deepEqual(boardCrop(b, fx.rect(255, 191, 1, 1)), fx.rect(655, 239, 1, 1))
  for (const q of [fx.rect(399, 60, 32, 32), fx.rect(656, 239, 1, 1), fx.rect(400, 239, 1, 2)])
    assert.throws(() => boardCrop(b, q, true))
  for (const r of [fx.rect(0.5, 0, 8, 8), fx.rect(0, 0, 0, 8), fx.rect(0, 0, 257, 1)])
    assert.throws(() => boardCrop(b, r))
})
test('large fixture covers far coordinates and both thumbnail scales without fractional cells', () => {
  const { width, height } = fx.setup('large')
  const marks = fx.marks(width, height)
  assert.equal(marks[3].b.right, 32768)
  for (const m of marks) for (const x of Object.values(m.b)) assert.equal(x % 16, 0)
})
test('100 writes exercise three sizes, with deterministic independent paths', () => {
  const a = fx.workload(500, 2, 3, 4)
  assert.deepEqual(a, fx.workload(500, 2, 3, 4))
  assert.notDeepEqual(a, fx.workload(100, 2, 3, 4))
  assert.notDeepEqual(a, fx.workload(500, 3, 3, 4))
  assert.equal(a.data.length, 256 * 256 * 3)
  for (const n of [0, 499, 501]) assert.throws(() => fx.workload(n, 1, 0, 0))
})
test('median and nearest-rank P95 retain slow outliers and exclude no measured batches', () => {
  const t = Array.from({ length: 30 }, (_, i) => i + 1).reverse()
  assert.deepEqual(timing(t), { n: 30, median: 15.5, p95: 29, max: 30 })
  assert.equal(t[0], 30)
  assert.deepEqual(timing([1, 3, 2]), { n: 3, median: 2, p95: 3, max: 3 })
  for (const bad of [[], [1, -1], [NaN]]) assert.throws(() => timing(bad))
})
test('a header, friendly profile string or out-of-range resource cannot prove a tagged 16-bit PSD', async () => {
  const bytes = Buffer.alloc(180)
  bytes.write('8BPS')
  bytes.writeUInt16BE(1, 4)
  bytes.writeUInt32BE(352, 14)
  bytes.writeUInt32BE(544, 18)
  bytes.writeUInt16BE(16, 22)
  bytes.writeUInt16BE(3, 24)
  bytes.write('sRGB IEC61966-2.1', 61)
  const spec = fx.setup('depth')
  assert.throws(() => verifyHeader(bytes, spec, false), /ICC_MISMATCH/)
  assert.throws(() => verifyHeader(bytes, spec, true))
  bytes.writeUInt32BE(42, 30)
  bytes.write('8BIM', 34)
  bytes.writeUInt16BE(1039, 38)
  bytes.writeUInt32BE(160, 42)
  assert.throws(() => verifyHeader(bytes, spec, false))
  await assert.rejects(auditRange('../runtime'))
})
test('the bundled UXP probe refuses unexpected host versions before opening a document', async () => {
  const source = await readFile(new URL('../probe/range.js', import.meta.url), 'utf8')
  const execute = new Function(
    'require',
    'spec',
    'return (async()=>{' +
      hostSource +
      rangeFixtures.toString() +
      '\n' +
      boardCrop.toString() +
      '\n' +
      source +
      '\n})()'
  )
  let result
  const folder = {
    async createFile(name, opts) {
      assert.equal(name, 'report.json')
      assert.equal(opts.overwrite, false)
      return {
        write: (v) => {
          result = JSON.parse(v)
        },
      }
    },
  }
  const uxp = {
    host: { version: '26.0' },
    storage: { localFileSystem: { getDataFolder: () => folder }, formats: {} },
  }
  await execute((name) => (name === 'uxp' ? uxp : {}), { mode: 'mixed' })
  assert.equal(result.status, 'failed')
  assert.match(result.error, /unsupported host/)
})
