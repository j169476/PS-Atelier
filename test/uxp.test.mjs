import test from 'node:test'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const src =
  hostSource +
  (await readFile('apps/uxp/photoshop.js', 'utf8')) +
  '\n' +
  (await readFile('apps/uxp/read.js', 'utf8'))
const bounds = { left: 0, top: 0, right: 2, bottom: 2 }
const request = {
  dir: 'file:test',
  target: 'T:/test/A0-manual.psd',
  id: 'test',
  bounds,
  instance: 'ps',
  key: 'ps:2',
  version: '7',
  layer: '4',
}

async function run(overrides = {}, fail = false, single = false, version = '25.9.0') {
  let reads = 0,
    releases = 0
  const files = {}
  const doc = {
    name: 'A0-manual.psd',
    id: 2,
    width: 1024,
    height: 1024,
    artboards: [],
    mode: 'RGBColorMode',
    bitsPerChannel: 'bitDepth8',
    colorProfileName: 'sRGB IEC61966-2.1',
    activeHistoryState: { id: 7 },
    saved: true,
    path: request.target,
    layers: [{ id: 4, kind: 'pixel', boundsNoEffects: bounds }],
    ...overrides,
  }
  const uxp = {
    host: { version },
    storage: {
      formats: { binary: 'bin' },
      localFileSystem: {
        getEntryWithUrl: async () => ({
          createFile: async (name) => ({
            write: async (data) => {
              files[name] = data
            },
          }),
        }),
      },
    },
  }
  const photoshop = {
    app: { documents: [doc] },
    imaging: {
      async getPixels(options) {
        reads++
        assert.equal(options.documentID, 2)
        assert.equal(options.layerID, 4)
        if (single) {
          assert.equal(options.targetSize.width, 2)
          assert.equal(options.targetSize.height, 2)
        } else assert.ok(!('targetSize' in options))
        return {
          level: fail === 'level' ? 3 : 0,
          sourceBounds: single && fail !== 'bounds' ? overrides.layers[0].boundsNoEffects : bounds,
          imageData: {
            width: 2,
            height: 2,
            components: 4,
            colorProfile: options.colorProfile,
            getData: async () => {
              if (fail === 'cancel') throw Error('private')
              if (fail === 'change') doc.activeHistoryState.id++
              const data = new Uint8Array(16).fill(255)
              if (fail === 'disagree') data[15] = 0
              return data
            },
            dispose: () => {
              releases++
            },
          },
        }
      },
    },
  }
  await runInNewContext('(async()=>{' + src + '})()', {
    request,
    require: (name) => ({ photoshop, uxp })[name],
  })
  return { reads, releases, output: JSON.parse(files['response.json']), pixels: files['pixels.bin'] }
}
test('single-shot reads accept 2027 and fail closed before reading on unknown versions', async () => {
  const current = await run({}, false, false, '28.0.0')
  assert.equal(current.output.host, '28.0.0')
  assert.equal(current.reads, 1)
  assert.equal((await run({}, false, false, '28.0.1')).reads, 0)
})
test('UXP refuses similarly named files, dirty state, changed history and missing layers before imaging', async () => {
  for (const patch of [
    { path: 'T:/other/A0-manual.psd' },
    { saved: false },
    { id: 3 },
    { activeHistoryState: { id: 8 } },
    { layers: [] },
    { artboards: [{}] },
    { artboards: undefined },
    { colorProfileName: 'Adobe RGB (1998)' },
    { bitsPerChannel: 'bitDepth16' },
    { width: 32768 },
  ]) {
    const r = await run(patch)
    assert.ok(r.output.error)
    assert.equal(r.reads, 0)
    assert.equal(r.pixels, undefined)
  }
})
test('UXP frees image data exactly once on success, failure and a change during imaging', async () => {
  for (const fail of [false, 'cancel', 'change']) {
    const r = await run({}, fail)
    assert.equal(r.reads, 1)
    assert.equal(r.releases, 1)
    if (fail) {
      assert.equal(r.pixels, undefined)
      assert.equal(r.output.error, fail === 'change' ? 'STALE_REVISION' : 'UNVERIFIED')
    } else assert.equal(r.pixels.byteLength, 16)
  }
})
test('one-pixel layers require exact coordinates, level zero and four identical samples', async () => {
  const point = { left: 1, top: 1, right: 2, bottom: 2 }
  for (const reason of [false, 'level', 'bounds', 'disagree']) {
    const response = await run({ layers: [{ id: 4, kind: 'pixel', boundsNoEffects: point }] }, reason, true)
    assert.equal(response.releases, 1)
    if (reason) {
      assert.equal(response.output.error, 'UNVERIFIED')
      assert.equal(response.pixels, undefined)
    } else {
      assert.equal(response.output.frame.width, 1)
      assert.equal(response.output.frame.height, 1)
      assert.deepEqual(response.output.frame.sourceBounds, point)
      assert.deepEqual([...new Uint8Array(response.pixels)], [255, 255, 255, 255])
    }
  }
})
