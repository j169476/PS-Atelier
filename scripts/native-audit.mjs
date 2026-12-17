// Independent layer-by-layer comparison for the two private acceptance fixtures.
// Keep compressed PSD data plus a single decoded plane in memory at a time.
import { readPsd, initializeCanvas, getLayerImageData, getLayerMaskImageData } from 'ag-psd'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { runtime } from '../adapters/identity.mjs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
initializeCanvas(
  () => {
    throw Error('NO_CANVAS')
  },
  (width, height) => {
    assert.ok(width * height <= 36 * 1024 ** 2)
    return { width, height, data: new Uint8ClampedArray(width * height * 4) }
  }
)
function layerDigest(l) {
  const im = getLayerImageData(l)
  if (!im) return null
  const { data, width, height } = im
  // Ignore RGB values under zero alpha and fully transparent padding.
  const words = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4)
  const h = createHash('sha256')
  let count = 0
  for (let y = 0; y < height; y++) {
    let first = width,
      last = -1
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (!data[4 * i + 3]) words[i] = 0
      else {
        count++
        if (first === width) first = x
        last = x
      }
    }
    if (last < 0) continue
    h.update(JSON.stringify([l.top + y, l.left + first, l.left + last]))
    h.update(words.subarray(y * width + first, y * width + last + 1))
  }
  return count ? { count, digest: h.digest('hex') } : null
}
function maskDigest(l) {
  const mask = l.mask
  if (!mask) return null
  const im = getLayerMaskImageData(l)
  const h = createHash('sha256')
  h.update(JSON.stringify([!!mask.disabled, mask.defaultColor]))
  if (im)
    for (let y = 0; y < im.height; y++) {
      const line = Buffer.alloc(im.width)
      let first = line.length,
        last = -1
      for (let x = 0; x < line.length; x++) {
        line[x] = im.data[4 * (y * im.width + x)]
        if (line[x] !== mask.defaultColor) {
          if (first === line.length) first = x
          last = x
        }
      }
      if (last < 0) continue
      h.update(JSON.stringify([mask.top + y, mask.left + first, mask.left + last]))
      h.update(line.subarray(first, last + 1))
    }
  return h.digest('hex')
}
async function examine(file, expected) {
  const bytes = await readFile(file)
  assert.equal(sha(bytes), expected)
  const doc = readPsd(bytes, { useRawData: true, skipThumbnail: true, skipLinkedFilesData: true })
  const rows = []
  function walk(nodes, path = []) {
    for (const l of nodes) {
      rows.push({ name: l.name, path, pixels: layerDigest(l), mask: maskDigest(l) })
      if (l.children) walk(l.children, [...path, l.name])
    }
  }
  walk(doc.children)
  return rows
}
const [id] = process.argv.slice(2)
assert.match(id, /^r[46]-[A-Za-z0-9_-]{6}$/)
const dir = join(runtime, 'native27', id)
const ref = JSON.parse(await readFile(join(runtime, 'ref' + id[1] + '.json')))
const { proof } = JSON.parse(await readFile(join(dir, 'report.json')))
assert.equal(proof.sourceSha, ref.sha)
const original = await examine(resolve(runtime, '..', ref.file), ref.sha)
const result = await examine(join(dir, 'edited.psd'), proof.outputSha)
assert.equal(original.length, ref.stats.count)
assert.equal(result.length, original.length + 1)
const added = result.pop()
assert.equal(added.name, proof.results[0].name)
assert.equal(added.pixels.count, proof.results[0].pixels)
const mismatches = []
for (const [i, l] of original.entries()) {
  const other = result[i]
  const changes = Object.keys(l).filter((k) => JSON.stringify(l[k]) !== JSON.stringify(other[k]))
  if (changes.length) mismatches.push({ index: i, changes })
}
const report = {
  sourceSha: ref.sha,
  outputSha: proof.outputSha,
  checked: original.length,
  masks: original.filter((l) => l.mask).length,
  sourceLayers: sha(JSON.stringify(original)),
  retainedLayers: sha(JSON.stringify(result)),
  added,
  mismatches,
}
await writeFile(join(dir, 'audit.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(report)
assert.deepEqual(mismatches, [])
