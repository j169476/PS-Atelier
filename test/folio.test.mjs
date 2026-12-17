import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { canvasFits, stagePlan } from '../core/drawing/canvas.mjs'
import { compileStudy } from '../scripts/build-live.mjs'
import { variantCase } from '../scripts/variant-case.mjs'
const source = await readFile('apps/uxp/live.js', 'utf8')

test('4K retains a pixel budget and ordered checkpoints', () => {
  assert.ok(canvasFits(4096, 3072) && canvasFits(2304, 4096))
  for (const [w, h] of [
    [63, 64],
    [4097, 64],
    [4096, 3073],
    [4096, 4096],
    [100, 80.1],
  ])
    assert.ok(!canvasFits(w, h))
  for (const a of [[], [0], [4], [1, 3, 2], [1, 1], [2.5], null]) assert.throws(() => stagePlan(a, 4))
  assert.deepEqual(stagePlan([1, 3], 4), [1, 3])
  const s = variantCase()
  s.stages = [2, 10]
  const ref = compileStudy(s)
  const { name, rgba } = s.layers[0]
  let calls = 0
  s.layers[0] = {
    name,
    raster() {
      calls++
      return rgba
    },
  }
  assert.deepEqual(compileStudy(s), ref)
  assert.equal(calls, 1)
  s.layers[0].raster = () => new Uint8Array(3)
  assert.throws(() => compileStudy(s))
  delete s.variants
  assert.throws(() => compileStudy(s))
})
test('strip uploads retain offsets, reconstruct odd heights and release on failure', async () => {
  const w = 4096,
    h = 1059,
    data = new Uint8Array(4 * w * h)
  for (let y = 0; y < h; y++) data.fill(y % 247, y * 4 * w, (y + 1) * 4 * w)
  let released = 0,
    fail = false
  const put = [],
    imaging = {
      createImageDataFromBuffer: async (raw, dim) => ({
        raw,
        dim,
        dispose() {
          released++
        },
      }),
      async putPixels({
        layerID,
        documentID,
        imageData: { raw, dim },
        targetBounds: { left, top },
        replace,
      }) {
        assert.equal(layerID, 9)
        assert.equal(documentID, 25)
        assert.ok(raw.length <= 8388608 && raw.length === 4 * dim.width * dim.height)
        assert.ok(Buffer.from(data.buffer, (top - 51) * w * 4, raw.length).equals(raw))
        put.push([left, top, dim.height, replace])
        if (fail && put.length === 2) throw Error('Cancelled')
      },
    }
  const write = runInNewContext(source + ';liveWrite', { require: () => ({ imaging }) })
  const run = () =>
    write({ id: 25 }, { id: 9 }, { left: 0, top: 51, right: w, bottom: 51 + h }, data, () => {})
  await run()
  assert.deepEqual(put, [
    [0, 51, 512, true],
    [0, 563, 512, false],
    [0, 1075, 35, false],
  ])
  put.length = 0
  fail = true
  await assert.rejects(run(), /Cancelled/)
  assert.equal(released, 5)
})
