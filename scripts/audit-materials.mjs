import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readPsd, initializeCanvas } from 'ag-psd'
import { PNG } from 'pngjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { materialCase } from './material-case.mjs'
import { comparePlane, inspectComposite } from './material-checks.mjs'

const [id] = process.argv.slice(2)
assert.match(id, /^t21-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
const home = join(runtime, id)
await local(runtime)
await local(home)
const file = (name, n = 65536) => readSmall(join(home, name), n)
const spec = JSON.parse(await file('spec.json'))
const host = JSON.parse(await file('report.json'))
const { width, height, study, layers } = spec
const sha = (b) => createHash('sha256').update(b).digest('hex')
assert.equal(spec.id, id)
assert.equal(typeof study, 'boolean')
assert.ok(
  photoshopVersions.includes(host.host) &&
    host.status === 'passed' &&
    host.originalUnchanged &&
    host.reopened &&
    host.clipVerified
)
assert.deepEqual(
  host.layers,
  layers.map((l) => l.name)
)
const lab = study ? null : materialCase()
if (lab) {
  assert.ok(host.selectionRestored && host.ringFilled)
  assert.deepEqual(
    host.layers,
    lab.layers.map((l) => l.name)
  )
}
assert.equal(width, study ? 1536 : 256)
assert.equal(height, width)
assert.ok(layers.length >= 3 && layers.length <= 20)
const psd = await file('study.psd', 160 * 1024 * 1024)
initializeCanvas(
  () => {
    throw Error('Unexpected canvas')
  },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
)
const header = readPsd(psd, { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true })
assert.ok(
  header.width === width && header.height === height && header.bitsPerChannel === 8 && header.colorMode === 3
)
assert.ok(!header.linkedFiles?.length && !header.artboards && header.children.length === layers.length + 1)
for (const layer of header.children) {
  assert.ok(
    !layer.placedLayer &&
      !layer.children &&
      !layer.adjustment &&
      !layer.vectorMask &&
      !layer.effects &&
      !layer.artboard
  )
  for (const r of [layer, layer.mask].filter(Boolean)) {
    assert.ok(
      r.left >= 0 &&
        r.top >= 0 &&
        r.right > r.left &&
        r.bottom > r.top &&
        r.right <= width &&
        r.bottom <= height
    )
  }
}
const doc = readPsd(psd, { useImageData: true, skipThumbnail: true })
assert.ok(doc.width === width && doc.height === height && doc.bitsPerChannel === 8 && doc.colorMode === 3)
assert.equal(doc.children.length, layers.length + 1)
const audit = {
  host: host.host,
  width,
  height,
  layerCount: doc.children.length,
  psdSha256: sha(psd),
  layers: [],
}
const [paper, ...stack] = doc.children
assert.ok(!paper.hidden && !paper.mask && !paper.clipping && paper.opacity === 1)
comparePlane(paper, Buffer.alloc(width * height * 4, 255), width, height)
for (const [i, l] of stack.entries()) {
  const s = layers[i],
    ref = lab?.layers[i]
  assert.equal(l.name, s.name)
  assert.ok(
    !l.hidden && l.opacity === 1 && l.blendMode === 'normal' && !l.children && !l.vectorMask && !l.effects
  )
  assert.equal(!!l.clipping, ref ? !!ref.clip : s.clip)
  assert.equal(!!l.mask, ref ? !!ref.mask : s.mask)
  const source = await file(i + '.rgba', width * height * 4)
  assert.equal(sha(source), s.sha256)
  const stats = comparePlane(l, ref ? ref.rgba : source, width, height)
  const row = { name: l.name, clipped: !!l.clipping, ...stats }
  assert.ok(row.covered > 0)
  if (l.mask) {
    assert.ok(!l.mask.disabled && !l.mask.invert)
    const gray = await file(i + '.gray', width * height)
    assert.equal(sha(gray), s.maskSha256)
    row.mask = comparePlane(l.mask, ref ? ref.mask : gray, width, height, true)
    assert.ok(row.mask.partial > 0)
  }
  audit.layers.push(row)
}
const image = Buffer.from(doc.imageData.data)
assert.equal(image.length, width * height * 4)
if (lab) audit.protection = inspectComposite(image, lab)
async function save(name, data) {
  const expected = Buffer.from(data)
  try {
    await writeFile(join(home, name), expected, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const previous = await file(name, expected.length)
    assert.ok(previous.equals(expected), 'Previously saved evidence differs: ' + name)
  }
}
await save('preview.png', PNG.sync.write({ width, height, data: image }))
await save('audit.json', JSON.stringify(audit, null, 2))
console.log(JSON.stringify(audit))
