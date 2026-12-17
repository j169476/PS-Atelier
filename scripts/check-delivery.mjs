// Photoshop-side verification of a fresh raster export. Never open the recipient's working file.
import { readFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import { readPsd } from 'ag-psd'
import assert from 'node:assert/strict'
import { runtime } from '../adapters/identity.mjs'
import { qaBundle } from './resume-probe.mjs'
import { runNative } from '../adapters/native-brushes.mjs'
import { bootPSD, hash, fileLimit } from '../adapters/folio-store.mjs'
import { readSmall } from '../adapters/store.mjs'
const [master, print] = process.argv.slice(2)
bootPSD()
const bytes = await readSmall(resolve(master), fileLimit)
const psd = readPsd(bytes, {
  skipLayerImageData: true,
  skipCompositeImageData: true,
  skipThumbnail: true,
  skipLinkedFilesData: true,
})
const { width, height, children } = psd
assert.ok(width * height <= 12 * 1024 ** 2)
assert.equal(children.at(-1).id, 60000)
assert.deepEqual(psd.imageResources.layerSelectionIds, [60000])
const im = PNG.sync.read(await readSmall(resolve(print), 80 * 1024 ** 2))
assert.equal(im.width, width)
assert.equal(im.height, height)
for (let i = 0; i < im.data.length; i += 4) if (!im.data[i + 3]) im.data.fill(0, i, i + 3)
const expected = createHash('sha512').update(im.data).digest('hex')
const rows = children
  .flatMap((l) => l.children || [l])
  .map((l) => [l.id, !l.hidden])
  .reverse()
const spec = { width, height, ops: [], delivery: 60000, testPaint: width >= 16 && height >= 16 }
const id = await qaBundle('native', spec, { 'source.psd': bytes })
const { log } = await runNative(id, spec, 600)
assert.ok(log.originalsIntact && log.restored && log.reopened)
assert.equal(log.groups, children.filter((l) => l.children).length)
assert.deepEqual(log.deliveryLayers, rows)
assert.equal(log.rgba, expected)
if (spec.testPaint) assert.ok(log.testPixels > 0)
assert.equal(hash(await readFile(resolve(master))), hash(bytes))
console.log(
  JSON.stringify({
    host: log.host,
    sha: hash(bytes),
    rgba: expected,
    groups: log.groups,
    layers: rows.length,
    active: log.active,
    testPixels: log.testPixels,
    originalsIntact: log.originalsIntact,
    restored: log.restored,
    exact: true,
  })
)
await unlink(join(runtime, id, 'source.psd'))
