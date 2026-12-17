import test from 'node:test'
import assert from 'node:assert/strict'
import { bounds, pixelReader, widths, halfSize } from '../scripts/measure.mjs'

const meta = {
  width: 2,
  height: 2,
  level: 0,
  components: 4,
  sourceBounds: { left: -1, top: 8, right: 1, bottom: 10 },
}
const data = Buffer.from([255, 255, 255, 0, 20, 60, 110, 128, 20, 60, 110, 128, 20, 60, 110, 0])
test('maps pyramid coordinates to half-open document bounds', () => {
  const level1 = { ...meta, level: 1 }
  assert.deepEqual(bounds(level1), { x: -2, y: 16, w: 4, h: 4 })
  const at = pixelReader(level1, data)
  assert.equal(at(-2, 18)[3], 128)
  assert.equal(at(1.99, 16)[3], 128)
  assert.equal(at(2, 16)[3], 0)
  assert.equal(at(-2, 20)[3], 0)
  assert.throws(() => at(NaN, 0))
})
test('rejects invalid regions, incorrect channel counts, partial payloads', () => {
  assert.throws(() => bounds({ ...meta, level: -1 }))
  assert.throws(() => bounds({ ...meta, sourceBounds: {} }))
  assert.throws(() => pixelReader({ ...meta, components: 3 }, data))
  assert.throws(() => pixelReader(meta, data.subarray(1)))
})
test('alpha-weighted thumbnail rejects pyramid input and keeps hidden RGB out', () => {
  assert.deepEqual([...halfSize(meta, data).bytes], [20, 60, 110, 64])
  assert.deepEqual([...halfSize(meta, Buffer.alloc(16)).bytes], [0, 0, 0, 0])
  assert.throws(() => halfSize({ ...meta, level: 1 }, data))
  assert.throws(() => halfSize({ ...meta, width: 3 }, data))
})
test('2x2 kernel covers corners on a non-square region without mixing blocks', () => {
  const big = { ...meta, width: 6, height: 4, sourceBounds: { left: 100, top: 300, right: 106, bottom: 304 } }
  const b = Buffer.alloc(96)
  for (let i = 0; i < 24; i++) b.set([Math.floor(i / 12) * 3 + Math.floor((i % 6) / 2), 0, 0, 255], i * 4)
  const result = halfSize(big, b)
  assert.deepEqual(Array.from(result.bytes.filter((v, i) => i % 4 === 0)), [0, 1, 2, 3, 4, 5])
  assert.equal(pixelReader(result.meta, result.bytes)(105, 303)[0], 5)
})
test('arc length samples recover a known 12-pixel stroke with nonuniform controls', () => {
  const a = widths(
    [
      [0, 0],
      [0, 0],
      [0, 0],
      [200, 0],
    ],
    (x, y) => [0, 0, 0, Math.abs(y) < 6 ? 255 : 0]
  )
  assert.deepEqual(a, Array(19).fill(12))
  assert.throws(() => widths(Array(4).fill([1, 1]), () => [0, 0, 0, 0]))
})
test('arc length sampling detects a linear width ramp', () => {
  const values = widths(
    [
      [0, 0],
      [0, 0],
      [0, 0],
      [200, 0],
    ],
    (x, y) => [0, 0, 0, Math.abs(y) < x / 10 ? 255 : 0]
  )
  assert.deepEqual(
    values,
    Array.from({ length: 19 }, (_, i) => (i + 1) * 2)
  )
})
