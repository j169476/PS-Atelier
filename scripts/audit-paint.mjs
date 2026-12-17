// Verify the PSD bytes independently of Photoshop. This runs after the local
// history probe, taking only run IDs and never accepting an arbitrary path.
import { readPsd, initializeCanvas } from 'ag-psd'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { runtime } from '../adapters/identity.mjs'
import { projectStore, readSmall } from '../adapters/store.mjs'

const [run, client, qa] = process.argv.slice(2)
assert.match(client, /^codex-[a-zA-Z0-9_-]{6}$/)
assert.match(qa, /^paint-check-[0-9a-f-]{36}$/)
const results = JSON.parse(await readSmall(join(runtime, client, 'checks.json'), 65536))
const record = results.results.find((r) => r.action === 'copy' && r.originalUnchanged)
assert.ok(record)
const store = await projectStore(run)
initializeCanvas(
  () => {
    throw Error('Unexpected canvas')
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
)
const decode = (bytes) => readPsd(bytes, { skipThumbnail: true, useImageData: true })
const sha = (data) => createHash('sha256').update(data).digest('hex')
const signature = (layer) => ({
  name: layer.name,
  hidden: Boolean(layer.hidden),
  opacity: layer.opacity,
  blendMode: layer.blendMode,
  bounds: [layer.left, layer.top, layer.right, layer.bottom],
  pixels: layer.imageData ? sha(layer.imageData.data) : null,
})
const original = decode(await store.readBaseline())
assert.equal(original.children.length, 18)
assert.equal(sha(original.imageData.data), record.initial)
const layers = original.children.map(signature)
for (const state of ['painted', 'restored']) {
  const doc = decode(await readSmall(join(runtime, qa, state + '.psd'), 32 * 1024 * 1024))
  const painted = state === 'painted'
  assert.equal(doc.width, 1024)
  assert.equal(doc.height, 1024)
  assert.equal(doc.children.length, painted ? 19 : 18)
  assert.equal(sha(doc.imageData.data), painted ? record.composite : record.initial)
  assert.deepEqual(doc.children.slice(0, 18).map(signature), layers)
  if (painted) {
    const top = doc.children.at(-1)
    assert.equal(top.name, 'T14 · Copy')
    const { data, width, height } = top.imageData
    let count = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (width * y + x) * 4
        if (!data[i + 3]) continue
        count++
        const j = 4 * ((top.top + y) * 1024 + top.left + x)
        for (let c = 0; c < 4; c++) assert.equal(data[i + c], doc.imageData.data[j + c])
      }
    assert.equal(count, record.targetPixels)
  }
  console.log(
    state,
    doc.children.length,
    'layers, 18 protected layer signatures match, composite',
    sha(doc.imageData.data)
  )
}
