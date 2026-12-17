// Redraw one guide group at a time between the audited Photoshop poses.
// Store only a crop. Verify the actual endpoints and reject moving coverage
// outside that crop, even when hidden by a static foreground object.
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { replayStroke } from './replay-ink.mjs'
import { renderGuideCrop } from '../core/drawing/guide-compose.mjs'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

function layer(width, height, source, crop) {
  let plane
  if (source.ink) {
    const {
      item: { bounds: b },
      data,
    } = replayStroke(width, height, source)
    plane = {
      left: b.left,
      top: b.top,
      imageData: { data, width: b.right - b.left, height: b.bottom - b.top },
    }
  } else {
    assert.ok(source.rgba instanceof Uint8Array && source.rgba.length === 4 * width * height)
    plane = { left: 0, top: 0, imageData: { width, height, data: source.rgba } }
  }
  const { left, top, imageData: im } = plane
  for (let y = 0, k = 3; y < im.height; y++) {
    const inside = top + y >= crop.top && top + y < crop.bottom
    for (let x = 0; x < im.width; x++, k += 4) {
      if (inside && left + x >= crop.left && left + x < crop.right) continue
      if (im.data[k]) throw Error('GUIDE_CROP_OVERFLOW ' + source.name)
    }
  }
  return plane
}

export async function buildGuideLoop({ a, b, report }, dir, { count, fps, crop, pose }) {
  const { width, height, group } = report
  assert.ok(Number.isInteger(count) && count >= 4 && count % 2 === 0 && count <= 240)
  assert.ok(Number.isInteger(fps) && fps > 0 && fps <= 60)
  const groups = a.document.children.slice(1)
  const index = groups.findIndex((g) => g.name === group)
  assert.ok(index >= 0)
  const visible = (rows) => rows.flatMap((g) => (g.hidden ? [] : g.children))
  const foreground = visible(groups.slice(index + 1))
  const w = crop.right - crop.left,
    h = crop.bottom - crop.top
  assert.ok(crop.right <= width && crop.bottom <= height)
  assert.ok(
    crop.left <= report.bounds.left &&
      crop.top <= report.bounds.top &&
      crop.right >= report.bounds.right &&
      crop.bottom >= report.bounds.bottom
  )
  // The viewer decodes the entire local sequence. Bound the working set.
  assert.ok(w * h * count <= 64 * 1024 * 1024)
  const lower = renderGuideCrop(visible(groups.slice(0, index)), crop)
  await mkdir(dir)
  const save = (name, data) => writeFile(join(dir, name), data, { flag: 'wx' })
  await save('base.png', a.preview)
  const frames = []
  for (let k = 0; k < count; k++) {
    const phase = k / count
    const { layers, setting, angle } = pose(phase)
    assert.ok(
      Array.isArray(setting) &&
        setting.length === 2 &&
        Number.isFinite(setting[0]) &&
        Number.isFinite(setting[1]) &&
        Number.isFinite(angle)
    )
    assert.deepEqual(
      layers.map((l) => l.name),
      groups[index].children.map((l) => l.name)
    )
    const dynamic = layers.map((l) => layer(width, height, l, crop))
    const data = renderGuideCrop([...dynamic, ...foreground], crop, lower)
    const part = layers.find((l) => l.name === report.guide.name).part
    assert.deepEqual(part.points[0], a.recipe.find((l) => l.name === report.guide.name).input.points[0])
    if (k === 0 || k === count / 2) {
      const target = k === 0 ? a : b
      assert.deepEqual(part, target.recipe.find((l) => l.name === report.guide.name).input)
      const expected = target.document.imageData.data
      for (let y = 0; y < h; y++) {
        const start = ((crop.top + y) * width + crop.left) * 4
        const row = Buffer.from(data.subarray(y * w * 4, (y + 1) * w * 4))
        assert.ok(
          row.equals(Buffer.from(expected.subarray(start, start + w * 4))),
          'Endpoint mismatch at frame ' + k + ' row ' + y
        )
      }
    }
    const file = String(k).padStart(3, '0') + '.png'
    await save(
      file,
      PNG.sync.write({ width: w, height: h, data: Buffer.from(data) }, { colorType: 2, deflateLevel: 4 })
    )
    frames.push({ file, part, setting, angle })
  }
  await save('loop.json', JSON.stringify({ width, height, crop, report, fps, frames }))
}
export async function guideHTML(dir, title = '随风') {
  const loop = JSON.parse(await readFile(join(dir, 'loop.json'), 'utf8'))
  const encode = async (name) => (await readFile(join(dir, name))).toString('base64')
  assert.ok(typeof title === 'string' && title.length > 0 && title.length <= 20)
  loop.title = title
  loop.base = await encode('base.png')
  // Store only RGB differences to the still pose with binary alpha. A pixel
  // is replaced exactly, with no blending between different poses.
  const base = PNG.sync.read(Buffer.from(loop.base, 'base64'))
  for (const [i, f] of loop.frames.entries()) {
    assert.equal(f.file, String(i).padStart(3, '0') + '.png')
    const im = PNG.sync.read(await readFile(join(dir, f.file)))
    for (let y = 0, p = 0; y < im.height; y++)
      for (
        let x = 0, q = 4 * ((y + loop.crop.top) * base.width + loop.crop.left);
        x < im.width;
        x++, p += 4, q += 4
      ) {
        if (im.data.readUInt32LE(p) === base.data.readUInt32LE(q)) im.data.writeUInt32LE(0, p)
      }
    f.image = PNG.sync.write(im, { deflateLevel: 4 }).toString('base64')
  }
  const template = await readFile(new URL('guide-review.html', import.meta.url), 'utf8')
  return template.replace('__LOOP__', () => JSON.stringify(loop).replaceAll('<', '\\u003c'))
}
