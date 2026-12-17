// Verify the PSD from disk, independent of the UXP DOM and its path IDs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import { inspectPsd } from '../adapters/checkpoints.mjs'
import { checkPsd } from '../adapters/workspace.mjs'
import { profile, runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { workKey } from '../core/contracts.mjs'
import { pathCase } from './path-case.mjs'

const [pair, run] = process.argv.slice(2)
assert.match(run, /^codex-[a-zA-Z0-9_-]{6}$/)
const { dir, store } = await profile(pair)
const home = join(runtime, run)
await local(home)
const read = async (name) => JSON.parse(await readSmall(join(home, name + '.json'), 65536))
const {
  versions: [v, first],
} = await read('restore')
const retained = await read('retain')
const expected = (await read('checks')).results.find((r) => r.originalUnchanged)
assert.equal(v.layers, 20)
assert.equal(first.layers, 18)
assert.equal(v.workKey, first.workKey)
const file = async (version) => {
  const root = join(dir, 'work-' + workKey.parse(version.workKey))
  const folder = join(root, 'checkpoint-' + workKey.parse(version.checkpointId))
  await local(root)
  await local(folder)
  const bytes = await readSmall(join(folder, 'image.psd'), 32 * 1024 * 1024)
  const proof = inspectPsd(bytes, 'copy', version.layers, checkPsd)
  assert.equal(proof.sha256, version.sha256)
  assert.equal(proof.composite, version.composite)
  return { proof, bytes }
}
const src = inspectPsd(await store.readBaseline(), 'copy', 18, checkPsd)
const prior = await file(first)
const { bytes, proof } = await file(v)
assert.deepEqual(prior.proof.signatures, src.signatures)
assert.deepEqual(prior.proof.savedPaths, src.savedPaths)
assert.deepEqual(proof.signatures.slice(0, 18), src.signatures)
assert.deepEqual(proof.savedPaths.slice(0, 4), src.savedPaths)
assert.equal(proof.savedPaths.length, 5)
const [name, paths, all] = proof.savedPaths[4]
assert.equal(name, 'Atelier ' + retained.requestId)
assert.equal(paths.length, 3)
assert.equal(all, false)
const model = pathCase(true)[1].subpaths
let maxError = 0
for (const [i, path] of paths.entries()) {
  assert.equal(path.open, false)
  assert.equal(path.fillRule, 'even-odd')
  assert.equal(path.operation, 'exclude')
  assert.equal(path.knots.length, 4)
  for (const [k, knot] of path.knots.entries()) {
    const p = model[i].points[k]
    assert.equal(knot.linked, p.kind === 'smooth')
    const positions = [p.incoming ?? p.anchor, p.anchor, p.outgoing ?? p.anchor].flatMap(([x, y]) => [
      300 + 0.8 * x - 0.6 * y,
      420 + 0.6 * x + 0.8 * y,
    ])
    assert.equal(knot.points.length, 6)
    for (let j = 0; j < 6; j++) maxError = Math.max(maxError, Math.abs(knot.points[j] - positions[j]))
  }
}
assert.ok(maxError <= 1 / 32768)
const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true })
const image = Buffer.from(psd.imageData.data)
assert.equal(createHash('sha256').update(image).digest('hex'), expected.composite)
const [smooth, corners] = psd.children.slice(-2)
const count = (l) => l.imageData.data.filter((v, i) => i % 4 === 3 && v > 0).length
assert.deepEqual([count(smooth), count(corners)], [12628, 3072])
const report = {
  protectedLayers: 18,
  protectedPaths: 4,
  retained: 1,
  subpaths: 3,
  anchors: 12,
  matchedCoordinates: 72,
  maxErrorPx: maxError,
  composite: expected.composite,
}
const crop = new PNG({ width: 384, height: 192 })
for (let y = 0; y < crop.height; y++) {
  const start = ((y + 320) * 1024 + 192) * 4
  image.copy(crop.data, y * crop.width * 4, start, start + crop.width * 4)
}
await writeFile(join(home, 'path-preview.png'), PNG.sync.write(crop), { flag: 'wx' })
await writeFile(join(home, 'path-audit.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(report)
