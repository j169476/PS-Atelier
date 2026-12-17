// Portable image sequences for local compositing. All files share a
// canvas and origin. Write the manifest last, only after decoding every PNG.
import { join } from 'node:path'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { waterPlate, verifyWaterPair } from './audit-water.mjs'
const digest = (data) => createHash('sha256').update(data).digest('hex')

export async function writeWaterSequence(dir, a, b, config, { fps = 24, frames = 96, onFrame } = {}) {
  const { width, height } = a.audit
  assert.ok(
    Number.isInteger(fps) && fps >= 1 && fps <= 60 && Number.isInteger(frames) && frames >= 4 && frames <= 240
  )
  assert.ok(width * height * frames <= 384 * 1024 * 1024)
  const proof = verifyWaterPair(a, b, config)
  const { base, foreground, sample, compose } = waterPlate(a, config)
  const canvas = Buffer.alloc(base.length)
  const files = {}
  await mkdir(dir)
  async function save(name, data) {
    const bytes = PNG.sync.write(
      { width, height, data: Buffer.from(data) },
      { deflateLevel: 3, filterType: 0 }
    )
    const file = join(dir, name)
    await writeFile(file, bytes, { flag: 'wx' })
    const decoded = PNG.sync.read(await readFile(file))
    assert.ok(decoded.width === width && decoded.height === height && decoded.data.equals(data))
    files[name] = digest(bytes)
  }
  await save('Base.png', base)
  const layers = ['Base.png', 'Reflection/%04d.png', 'Crests/%04d.png']
  for (const name of ['Reflection', 'Crests']) await mkdir(join(dir, name))
  for (const [i, l] of foreground.entries()) {
    const name = 'Front-' + String(i + 1).padStart(2, '0') + '.png'
    layers.push(name)
    canvas.fill(0)
    const im = l.imageData
    for (let y = 0, p = 0; y < im.height; y++)
      for (let x = 0, q = 4 * ((l.top + y) * width + l.left); x < im.width; x++, p += 4, q += 4)
        if (im.data[p + 3]) canvas.set(im.data.subarray(p, p + 4), q)
    await save(name, canvas)
  }
  const composites = []
  let start
  for (let i = 0; i <= frames; i++) {
    const pass = sample({ x: config.first.x, y: config.first.y, phase: i / frames })
    const data = compose(pass)
    if (!i) {
      start = digest(data)
      assert.equal(start, a.audit.composite)
    }
    if (i === frames) {
      assert.equal(digest(data), start)
      break
    }
    composites.push(digest(data))
    canvas.fill(0, 0, config.line * width * 4)
    for (const [j, pixels] of [pass.reflection, pass.crests].entries()) {
      canvas.set(pixels, config.line * width * 4)
      await save(layers[j + 1].replace('%04d', String(i + 1).padStart(4, '0')), canvas)
    }
    if (onFrame) await onFrame(data, i)
  }
  const result = {
    width,
    height,
    colour: 'sRGB',
    bits: 8,
    alpha: 'straight',
    composite: 'normal source-over in sRGB, round to nearest byte after each layer',
    origin: 'top left',
    bottomToTop: layers,
    start: 1,
    frames,
    fps,
    loop: true,
    proof,
    sha256: files,
    rgbaSHA256: composites,
  }
  await writeFile(join(dir, 'layers.json'), JSON.stringify(result, null, 2), { flag: 'wx' })
  return result
}
