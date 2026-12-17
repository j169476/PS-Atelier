// Image-space probes on the exact 2048px A2 layout. RGB values are encoded
// sRGB. Y' is a code-value proxy for contrast, not a radiometric reading.
import assert from 'node:assert/strict'
import { auditLive } from './audit-live.mjs'
import { readSmall } from '../adapters/store.mjs'
import { runtime } from '../adapters/identity.mjs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const [label, id] = process.argv.slice(2)
const { audit, title, captures } = await auditLive(label, id)
assert.ok(audit.width === 2048 && audit.height === 2048 && title === '星扣与双缎 · A2')
const area = 2048 * 2048
async function coverage(name) {
  const index = audit.layers.findIndex((l) => l.name === name)
  assert.ok(index >= 0)
  const { bounds: b, sha256 } = audit.layers[index]
  const bytes = await readSmall(join(runtime, 'live-' + label, index + '.rgba'), area * 4)
  const mask = new Uint8Array(area)
  for (let y = b.top, k = 0; y < b.bottom; y++)
    for (let x = b.left; x < b.right; x++, k += 4) {
      mask[y * 2048 + x] = bytes[k + 3]
      if (!bytes[k + 3]) bytes.fill(0, k, k + 3)
    }
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256)
  return mask
}
const thread = await coverage('金线与蓝绣'),
  silk = await coverage('双缎 · 固有色')
const brooch = await coverage('镂银与蓝晶'),
  glass = await coverage('吊环与水滴'),
  petals = await coverage('花瓣与花蕊')
const luminance = (rgb, i) => 0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]
function cloth(rgb, x0, y0, sign) {
  const values = [],
    deltas = []
  for (let y = y0; y < y0 + 250; y++)
    for (let x = x0; x < x0 + 250; x++) {
      const i = y * 2048 + x
      assert.ok(silk[i] === 255 && !brooch[i] && !glass[i] && !petals[i])
      const l = luminance(rgb, i)
      values.push(l)
      // Compare a dense stitch to adjacent bare cloth on both sides.
      if (thread[i] < 170) continue
      for (const stride of [1, 2048]) {
        const a = i - stride * 5,
          b = i + stride * 5
        if (thread[a] || thread[b]) continue
        deltas.push(sign * (l - (luminance(rgb, a) + luminance(rgb, b)) / 2))
        break
      }
    }
  const ascending = (a, b) => a - b
  values.sort(ascending)
  deltas.sort(ascending)
  const p05 = values[3125],
    p95 = values[59375],
    contrast = deltas[Math.floor(deltas.length / 2)]
  assert.ok(
    values[0] > 0 && values.at(-1) < 255 && p95 - p05 > 25 && deltas.length > 100 && contrast > 10,
    JSON.stringify({ min: values[0], max: values.at(-1), p05, p95, n: deltas.length, contrast })
  )
  return { p05, p95, stitches: deltas.length, contrast }
}
const result = []
for (const [k, rgb] of captures.entries()) {
  const s = k % 2 ? 1 : -1
  const dark = cloth(rgb, 404, 75, 1),
    light = cloth(rgb, 1370, 1290, -1)
  let sum = 0,
    xSum = 0
  for (let y = 710; y < 810; y++)
    for (let x = 940; x < 1108; x++) {
      const l = luminance(rgb, y * 2048 + x)
      if (l > 240) {
        sum++
        xSum += x + 0.5
      }
    }
  assert.ok(sum > 10 && (xSum / sum - 1024) * s > 20)
  result.push({ view: audit.views[k].name, gemX: xSum / sum, dark, light })
}
for (const side of ['左', '右']) {
  const rim = await coverage(side + ' · 断续边光')
  let left = 0,
    right = 0
  for (let i = 0; i < area; i++)
    if (rim[i]) {
      assert.ok(brooch[i] || glass[i] || petals[i] || silk[i])
      if (!brooch[i] || petals[i] || glass[i]) continue
      if (i % 2048 < 1024) left += rim[i]
      else right += rim[i]
    }
  assert.ok(side === '左' ? left > right : right > left)
  for (const r of result) if (r.view.startsWith(side)) r.rimLeftFraction = left / (left + right)
}
console.log(JSON.stringify(result, null, 2))
