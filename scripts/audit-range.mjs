import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { rangeFixtures } from '../core/drawing/range-fixtures.mjs'
import { toNative16, toFull16, previewRGB, boardCrop } from '../core/drawing/range.mjs'

const fx = rangeFixtures()
const digest = (b) => createHash('sha256').update(b).digest('hex')
const profiles = {
  [fx.srgb]: '2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e',
  [fx.wide]: 'e5f6ffb83b6d3491301dd750975684cc5cc2a1951c994a14b08cfdaa0d75a041',
}
// Read the document header and actual ICC resource, not a string in XMP.
// Both PSD and PSB use a 32-bit size for the image resources section.
export function verifyHeader(raw, { width, height, depth, profile }, psb) {
  assert.equal(raw.toString('ascii', 0, 4), '8BPS')
  assert.equal(raw.readUInt16BE(4), psb ? 2 : 1)
  assert.equal(raw.readUInt32BE(14), height)
  assert.equal(raw.readUInt32BE(18), width)
  assert.equal(raw.readUInt16BE(22), depth)
  assert.equal(raw.readUInt16BE(24), 3)
  let p = 30 + raw.readUInt32BE(26)
  const end = p + 4 + raw.readUInt32BE(p)
  assert.ok(end < raw.length)
  let icc
  for (p += 4; p < end;) {
    assert.equal(raw.toString('ascii', p, p + 4), '8BIM')
    const id = raw.readUInt16BE(p + 4),
      name = 1 + raw[p + 6]
    p += 6 + name + (name % 2)
    const count = raw.readUInt32BE(p)
    p += 4
    assert.ok(p + count + (count % 2) <= end)
    if (id === 1039) {
      assert.ok(!icc && count >= 132 && raw.readUInt32BE(p) === count)
      icc = digest(raw.subarray(p, p + count))
    }
    p += count + (count % 2)
  }
  assert.ok(icc && icc === profiles[profile], 'ICC_MISMATCH')
  return { container: psb ? 'PSB' : 'PSD', fileBytes: raw.length, icc }
}
function compare(actual, expected, label) {
  assert.equal(actual.length, expected.length, label)
  for (let i = 0; i < actual.length; i++)
    if (actual[i] !== expected[i]) throw Error(label + ' mismatch at ' + i)
}
function plane(t, depth, full) {
  const max = depth === 16 ? 32768 : 255
  const out = depth === 16 ? new Uint16Array(t.width * t.height * 4) : new Uint8Array(t.width * t.height * 4)
  for (let i = 0, p = 0; i < t.data.length; i += t.n, p += 4)
    for (let c = 0; c < 4; c++) {
      const v = c === t.n ? max : t.full ? toNative16(t.data[i + c]) : t.data[i + c]
      out[p + c] = full ? toFull16(v) : v
    }
  return out
}

function verifyChart(mode, take) {
  const { width, height, depth, profile } = fx.setup(mode)
  const full = fx.rect(0, 0, width, height)
  const max = depth === 16 ? 32768 : 255
  const native = take('native', full, depth, profile)
  const preview = take('preview', full, 8, fx.srgb)
  const expected = new Uint16Array(native.length).fill(max)
  let alphaPeak = 0,
    previewPeak = 0,
    collapsed = 0,
    changedRGB = 0,
    quantizationPeak = 0
  for (const [i, t] of fx.chart(mode).entries()) {
    const input = plane(t, depth, false)
    compare(take('layer' + i, t.b, depth, profile), input, 'layer ' + i)
    if (depth === 16) {
      const expanded = take('full' + i, t.b, depth, profile, true)
      compare(expanded, plane(t, depth, true), 'full ' + i)
      if (t.full)
        for (let j = 0; j < t.width * t.height; j++) {
          const error = Math.abs(expanded[4 * j] - j)
          if (error) collapsed++
          quantizationPeak = Math.max(quantizationPeak, error)
        }
    }
    for (let y = 0, k = 0; y < t.height; y++)
      for (let x = 0, p = 4 * ((t.b.top + y) * width + t.b.left); x < t.width; x++, p += 4, k += 4) {
        const alpha = input[k + 3] / max
        for (let c = 0; c < 3; c++) {
          expected[p + c] = Math.round(input[k + c] * alpha + max * (1 - alpha))
          if (alpha === 1) assert.equal(native[p + c], input[k + c])
        }
      }
  }
  for (let p = 0; p < native.length; p += 4) {
    assert.ok(native[p + 3] === max && preview[p + 3] === 255)
    const check = previewRGB(native[p] / max, native[p + 1] / max, native[p + 2] / max, profile === fx.wide)
    let diff = false
    for (let c = 0; c < 3; c++) {
      alphaPeak = Math.max(alphaPeak, Math.abs(native[p + c] - expected[p + c]))
      previewPeak = Math.max(previewPeak, Math.abs(preview[p + c] - check[c]))
      if (Math.abs(preview[p + c] - Math.round((255 * native[p + c]) / max)) > 1) diff = true
    }
    if (diff) changedRGB++
  }
  assert.ok(alphaPeak <= 1 && previewPeak <= 1, 'unexpected composition or proof')
  assert.equal(changedRGB > 0, profile === fx.wide)
  if (depth === 16) assert.ok(collapsed === 32767 && quantizationPeak === 1)
  return {
    preview,
    result: {
      alphaPeak,
      previewPeak,
      changedRGB,
      ...(depth === 16 ? { nativeLevels: 32769, fullInputs: 65536, collapsed, quantizationPeak } : {}),
    },
  }
}
function verifyGeometry(mode, take, log) {
  const boards = mode === 'boards'
  const w = boards ? 656 : 32768,
    h = boards ? 240 : 256
  const area = fx.rect(0, 0, w, h)
  const scale = boards ? 2 : 16
  const areas = boards ? [fx.rect(0, 0, 320, 240), fx.rect(400, 48, 256, 192)] : [area]
  const expected = Buffer.alloc(w * h * 4, 255)
  const zoom = boards ? [50, 150] : [12.5, 100]
  if (boards) {
    assert.deepEqual(log.beforeAreas, areas)
    assert.deepEqual(log.afterAreas, areas)
    for (const z of zoom) for (const s of ['before', 'after']) assert.equal(log[s + 'Zoom' + z], z)
    for (let p = 3; p < expected.length; p += 4) expected[p] = 0
  } else {
    assert.deepEqual(log.beforeZoom, zoom)
    assert.deepEqual(log.afterZoom, zoom)
  }
  for (const [i, b] of areas.entries()) {
    if (boards)
      for (let y = b.top; y < b.bottom; y++) expected.fill(255, 4 * (y * w + b.left), 4 * (y * w + b.right))
    for (const [j, t] of fx.marks(b.right - b.left, b.bottom - b.top, i).entries()) {
      const at = boardCrop(b, t.b),
        data = plane(t, 8, false)
      assert.deepEqual(boardCrop(b, at, true), t.b)
      const names = boards ? ['child' + i + '-' + j] : ['z13-' + j, 'z100-' + j]
      for (const name of names) compare(take(name, at, 8, fx.srgb), data, name)
      for (let y = 0; y < 32; y++)
        expected.set(data.subarray(y * 128, (y + 1) * 128), 4 * ((at.top + y) * w + at.left))
    }
  }
  for (const name of boards ? ['full50', 'full150'] : ['full'])
    compare(take(name, area, 8, fx.srgb), expected, 'whole')
  const thumb = take('thumb', fx.rect(0, 0, w / scale, h / scale), 8, fx.srgb, false, true)
  for (let y = 0, i = 0; y < h; y += scale)
    for (let x = 0; x < w; x += scale)
      for (let c = 0; c < 4; c++, i++) assert.equal(thumb[i], expected[4 * (y * w + x) + c])
  return {
    preview: boards ? expected : thumb,
    result: {
      marks: areas.length * 5,
      zoom,
      thumbnail: [w / scale, h / scale],
      ...(boards
        ? {
            areas,
            createdSecond: log.events[1].made,
            canvasWidths: [log.beforeCanvas.right, log.afterCanvas.right],
          }
        : {}),
    },
  }
}
export function timing(ms) {
  assert.ok(ms.length && ms.every((n) => Number.isInteger(n) && n >= 0))
  const sorted = [...ms].sort((a, b) => a - b)
  const mid = Math.floor(ms.length / 2)
  return {
    n: ms.length,
    median: ms.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
    p95: sorted[Math.ceil(0.95 * ms.length) - 1],
    max: sorted.at(-1),
  }
}
function verifyPerf(log, take) {
  const { width: w, height: h } = log.plan
  const last = fx.workload(10, 102, w - 288, h - 320)
  compare(take('last', last.b, 8, fx.srgb), plane(last, 8, false), 'last tile')
  assert.ok(log.shape.layers.length === 2 && log.shape.layers[0].name === 'Tile')
  const writes = {},
    reads = {}
  for (const n of [10, 100, 500]) {
    assert.equal(log.writes[n].length, n === 10 ? 34 : 33)
    writes[n] = timing(log.writes[n])
  }
  for (const k of ['tile', 'thumb', 'full']) {
    const data = log.reads[k],
      bytes = k === 'full' ? w * h * 4 : 256 * 256 * 4
    assert.ok(data.length === 30 && data.every((q) => q.bytes === bytes))
    reads[k] = { ...timing(data.map((q) => q.ms)), bytes }
  }
  return { result: { writes, reads } }
}
export async function auditRange(id, allowReplay = true) {
  assert.match(id, /^t31-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  const dir = join(runtime, id)
  await local(runtime)
  await local(dir)
  const file = (name, n = 65536) => readSmall(join(dir, name), n)
  const spec = JSON.parse(await file('spec.json')),
    log = JSON.parse(await file('report.json'))
  const { mode } = spec
  const plan = fx.setup(mode),
    perf = mode.startsWith('perf')
  assert.ok(
    spec.id === id &&
      mode === log.mode &&
      photoshopVersions.includes(log.host) &&
      log.status === 'captured' &&
      log.originalsIntact === true
  )
  assert.deepEqual(log.plan, plan)
  const format = {
    width: plan.width,
    height: plan.height,
    depth: 'bitDepth' + plan.depth,
    profile: plan.profile,
    mode: 'RGBColorMode',
  }
  const filename = mode === 'large' ? 'sample.psb' : 'sample.psd'
  if (spec.replay) {
    assert.ok(allowReplay && !perf && log.replay && log.reopened)
    const original = await auditRange(spec.replay, false)
    assert.equal(original.mode, mode)
    const src = join(runtime, spec.replay)
    const ref = JSON.parse(await readSmall(join(src, 'report.json'), 65536))
    for (const k of Object.keys(ref).filter((k) => k.startsWith('after') || k.startsWith('reopened')))
      assert.deepEqual(log[k], ref[k], k)
    const shots = ref.captures.filter((c) => c.name.startsWith('after-'))
    assert.deepEqual(log.captures, shots)
    assert.equal(digest(await file(filename, 32 * 1024 * 1024)), original.sha256)
    for (const c of shots) {
      const key = c.name + '.bin'
      assert.ok((await file(key, c.bytes)).equals(await readSmall(join(src, key), c.bytes)), 'replay ' + key)
    }
    const result = {
      mode,
      host: log.host,
      replayVerified: true,
      checked: shots.length,
      sha256: original.sha256,
    }
    await record('audit.json', Buffer.from(JSON.stringify(result, null, 2) + '\n'))
    return result
  }
  assert.ok(!log.replay)
  assert.deepEqual(log.createdFormat, format)
  assert.ok(log.shape.paths === 0 && log.shape.boards === (mode === 'boards' ? 2 : 0))
  let fingerprint
  const result = { mode, host: log.host, ...plan }
  if (!perf) {
    assert.equal(log.reopened, true)
    assert.deepEqual(log.reopenedShape, log.shape)
    if (mode === 'boards') format.width = 656
    const count = mode === 'boards' ? 2 : mode === 'large' ? 6 : 4
    assert.equal(log.shape.layers.length, count)
    if (mode === 'boards') {
      for (let i = 0; i < 2; i++) {
        const board = log.shape.layers.find((l) => l.name === 'Board-' + i)
        assert.ok(board && board.children.length === (i === 0 ? 6 : 5))
        for (const [j, t] of fx.marks(i ? 256 : 320, i ? 192 : 240, i).entries()) {
          const layer = board.children.find((l) => l.name === 'Mark-' + i + '-' + j)
          assert.deepEqual(layer.bounds, boardCrop(log.afterAreas[i], t.b))
        }
      }
    } else {
      const layers = mode === 'large' ? fx.marks(plan.width, plan.height) : fx.chart(mode)
      for (const [i, t] of layers.entries()) {
        const l = log.shape.layers[count - 2 - i]
        assert.equal(l.name, (mode === 'large' ? 'Mark-0-' : 'Plate-') + i)
        assert.deepEqual(l.bounds, t.b)
      }
      assert.equal(log.shape.layers.at(-1).name, 'background')
    }
    assert.deepEqual(log.reopenedFormat, format)
    const psb = mode === 'large'
    const bytes = await file(psb ? 'sample.psb' : 'sample.psd', 32 * 1024 * 1024)
    fingerprint = digest(bytes)
    Object.assign(result, verifyHeader(bytes, { ...plan, width: format.width }, psb))
  }
  const captures = new Map()
  assert.equal(
    log.captures.length,
    perf ? 1 : mode === 'large' ? 24 : mode === 'boards' ? 26 : plan.depth === 16 ? 16 : 10
  )
  for (const cap of log.captures) {
    const { name, ...meta } = cap
    assert.match(name, /^(?:last|(?:before|after)-[a-z0-9-]{1,28})$/)
    assert.ok(
      !captures.has(name) &&
        meta.components === 4 &&
        [8, 16].includes(meta.bits) &&
        meta.bytes === (meta.width * meta.height * 4 * meta.bits) / 8
    )
    const data = await file(name + '.bin', 32 * 1024 * 1024)
    assert.equal(data.length, meta.bytes)
    captures.set(name, { meta, data })
  }
  const take = (key, b, bits, profile, full = false, thumb = false) => {
    const name = perf ? key : 'before-' + key
    const { meta, data } = captures.get(name)
    captures.delete(name)
    assert.equal(meta.bits, bits)
    assert.equal(meta.full, full)
    assert.equal(meta.profile, profile)
    assert.ok(meta.width === b.right - b.left && meta.height === b.bottom - b.top)
    // Thumbnail sourceBounds refer to the mip level. Verify their full
    // content independently instead of treating them as document coordinates.
    if (!thumb) {
      assert.equal(meta.level, 0)
      assert.deepEqual(meta.bounds, b)
    }
    if (!perf) {
      const second = captures.get('after-' + key)
      assert.deepEqual(second.meta, meta)
      assert.ok(data.equals(second.data), 'reopen mismatch ' + key)
      captures.delete('after-' + key)
    }
    if (bits === 8) return data
    const words = new Uint16Array(data.length / 2)
    for (let i = 0; i < words.length; i++) words[i] = data.readUInt16LE(i * 2)
    return words
  }
  const { result: measures, preview } = perf
    ? verifyPerf(log, take)
    : ['large', 'boards'].includes(mode)
      ? verifyGeometry(mode, take, log)
      : verifyChart(mode, take)
  assert.equal(captures.size, 0)
  Object.assign(result, measures)
  if (preview) {
    const [width, height] = mode === 'large' ? measures.thumbnail : [format.width, format.height]
    const img = PNG.sync.write({ width, height, data: Buffer.from(preview) })
    await record('preview.png', img)
  }
  async function record(name, data) {
    try {
      await writeFile(join(dir, name), data, { flag: 'wx' })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      assert.ok(data.equals(await file(name, data.length)))
    }
  }
  if (!perf) await record('source.sha256', Buffer.from(fingerprint))
  await record('audit.json', Buffer.from(JSON.stringify(result, null, 2) + '\n'))
  if (!perf) result.sha256 = fingerprint
  return result
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(await auditRange(process.argv[2]))
