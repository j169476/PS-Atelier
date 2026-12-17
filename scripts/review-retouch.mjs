// Local review evidence from complete, authenticated Photoshop versions.
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { credentials, runtime } from '../adapters/identity.mjs'
import { retouchLedger } from '../adapters/retouch.mjs'
import { fingerprint } from '../adapters/retouch-psd.mjs'
import { readSmall } from '../adapters/store.mjs'
import { ensure } from '../core/contracts.mjs'
import { reviewHTML } from './audit-live.mjs'

const png = ({ width, height, data }) => PNG.sync.write({ width, height, data: Buffer.from(data) })
export function comparePlate(before, after, report) {
  const { bounds: b, composite: changed } = report
  const width = b.right - b.left,
    height = b.bottom - b.top
  const data = Buffer.alloc(4 * width * height)
  const merged = Buffer.from(before.data)
  let peak = 0
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * ((y + b.top) * before.width + x + b.left)
      for (let c = 0; c < 4; c++) {
        const v = after.data[i + c]
        peak = Math.max(peak, Math.abs(merged[i + c] - v))
        data[4 * (y * width + x) + c] = merged[i + c] = v
      }
    }
  ensure(merged.equals(Buffer.from(after.data)) && peak > 0)
  return { bounds: b, changed, peak, image: png({ width, height, data }) }
}

export async function reviewRetouch(id) {
  const options = await credentials(id, 'region', false, false, true)
  const { versions, frozen } = await retouchLedger(options).load()
  ensure(!frozen && versions.length === 3, 'CHECKPOINT_INVALID')
  const { program } = options.store
  const base = versions[0].doc.imageData
  const images = [],
    comparisons = [],
    steps = []
  for (const [i, v] of versions.slice(1).entries()) {
    const { image, ...metric } = comparePlate(versions[i].doc.imageData, v.doc.imageData, v.report)
    images.push(image)
    comparisons.push({ name: i ? '02 · 发梢弧度' : '01 · 暖色双星', ...metric })
    steps.push({ action: v.action, revision: v.revision, undo: v.undo, ...v.report })
  }
  const html = await reviewHTML({
    title: 'A1 · 双星与发梢',
    sequence: true,
    images,
    preview: png(base),
    audit: {
      width: base.width,
      height: base.height,
      groups: Array(program.groups),
      paths: program.paths,
      comparisons,
    },
  })
  const dir = join(runtime, 'review-' + id)
  await mkdir(dir)
  const save = (name, data) => writeFile(join(dir, name), data, { flag: 'wx' })
  for (const [i, v] of versions.slice(1).entries()) {
    const bytes = await readSmall(
      join(options.data, 'Atelier-' + id.slice(7) + '-' + (i + 1) + '.psd'),
      64 * 1024 * 1024
    )
    ensure(fingerprint(bytes) === v.revision)
    await save((i ? 'Final' : 'Warm') + '.psd', bytes)
  }
  await save('Final.png', png(versions[2].doc.imageData))
  await save('Compare.html', html)
  await save('Audit.json', JSON.stringify({ source: program.source, steps }, null, 2))
  return dir
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  console.log(await reviewRetouch(process.argv[2]))
