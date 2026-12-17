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
import { inkEye } from './ink-eye.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { outlineCases } from './outline-case.mjs'
import { localEdit, measure, topology } from './outline-measure.mjs'

const [pair, run] = process.argv.slice(2)
assert.match(run, /^codex-[a-zA-Z0-9_-]{6}$/)
const { dir, info } = await profile(pair)
assert.ok(info.outlines)
const home = join(runtime, run)
await local(home)
const read = async (name) => JSON.parse(await readSmall(join(home, name + '.json'), 65536))
const {
  versions: [v],
} = await read('restore')
const { results } = await read('checks')
assert.equal(v.layers, 9)
assert.equal(v.paths, 8)
const root = join(dir, 'work-' + workKey.parse(v.workKey))
const folder = join(root, 'checkpoint-' + workKey.parse(v.checkpointId))
await local(root)
await local(folder)
const bytes = await readSmall(join(folder, 'image.psd'), 32 * 1024 * 1024)
const proof = inspectPsd(bytes, 'new', 9, checkPsd)
assert.equal(proof.sha256, v.sha256)
assert.equal(proof.composite, v.composite)
const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true })
const image = Buffer.from(psd.imageData.data)
const sha = (data) => createHash('sha256').update(data).digest('hex')
assert.equal(sha(image), results[8].composite)
const study = results[0].name === '01 Deep jade'
const strokes = study ? inkEye() : outlineCases(),
  report = { strokes: [] }
let original
for (let i = 0; i < strokes.length; i++) {
  const [name, paths] = proof.savedPaths[i]
  assert.equal(name, 'Atelier ' + (await read('stroke-' + i)).requestId)
  const row = results[i]
  const [expected, op] = strokes[i]
  assert.equal(row.name, expected.name)
  if (op.op === 'path.fill') {
    const { parts } = pathGeometry().compile(op)
    assert.equal(parts.length, paths.length)
    for (const [j, p] of paths.entries()) {
      assert.ok(!p.open && p.fillRule === 'even-odd' && p.operation === 'exclude')
      assert.deepEqual(
        p.knots.map((k) => k.points),
        parts[j].points.map((q) => [...q.incoming, ...q.anchor, ...q.outgoing])
      )
    }
  } else {
    assert.equal(paths.length, row.contours)
    const lines = paths.map((p) => {
      assert.ok(!p.open && p.fillRule === 'even-odd' && p.operation === 'exclude')
      const pts = p.knots.map(({ points }) => {
        const a = points.slice(2, 4)
        assert.deepEqual(points, [...a, ...a, ...a])
        return a
      })
      return [...pts, pts[0]]
    })
    assert.equal(createHash('sha512').update(JSON.stringify(lines)).digest('hex'), row.digest)
  }
  const layer = psd.children[i + 1]
  assert.ok(!layer.hidden && layer.name === row.name)
  const data = Buffer.alloc(4194304),
    w = layer.right - layer.left
  for (let y = layer.top; y < layer.bottom; y++)
    data.set(
      layer.imageData.data.subarray((y - layer.top) * 4 * w, (y - layer.top + 1) * 4 * w),
      4 * (y * 1024 + layer.left)
    )
  // Match ps_preview's canonical transparent black. Photoshop can store
  // hidden RGB under zero alpha. Keep all other channels byte-exact.
  for (let p = 0; p < data.length; p += 4) if (!data[p + 3]) data.writeUInt32BE(0, p)
  assert.equal(sha(data), row.layer)
  if (study) {
    report.strokes.push({ name: row.name, op: op.op, paths: paths.length, painted: row.painted })
    continue
  }
  const stations = measure(strokes[i][1], i, data)
  const checks = topology(data, i)
  if (i === 0) original = data
  if (i === 1) report.tail = localEdit(original, data)
  report.strokes.push({
    name: row.name,
    ...checks,
    maxError: Math.max(...stations.map((s) => s.error)),
    stations,
  })
}
const save = (name, data) => writeFile(join(home, name), data, { flag: 'wx' })
const preview = study ? image.subarray(248 * 4096, 728 * 4096) : image
await save('outline-preview.png', PNG.sync.write({ width: 1024, height: study ? 480 : 1024, data: preview }))
await save('outline-audit.json', JSON.stringify(report, null, 2))
if (study) console.table(report.strokes)
else
  console.table(
    report.strokes.map(({ name, stations, maxError, connectedPixels }) => ({
      name,
      sections: stations.length,
      maxError,
      connectedPixels,
    }))
  )
if (!study) console.log('Tail edit', report.tail)
