import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { sha } from '../adapters/edition.mjs'

const url = (bytes) => 'data:image/png;base64,' + bytes.toString('base64')

// Compute binary masks before browser color management or scaling. Blending
// a dimmed preview behind them is a display choice, not a tolerance.
export function sceneDeck({ title, audit, captures }, files) {
  const { scene, width, height, views, pairs } = audit
  const n = 2 ** scene.edits.length
  assert.ok(views.length === n && captures.length === n && files.length === n && n <= 8)
  for (const [i, bytes] of captures.entries()) {
    assert.equal(bytes.length, 3 * width * height)
    assert.equal(sha(bytes), views[i].sha256)
    assert.equal(views[i].peakError, 0)
    assert.equal(files[i].name, views[i].name)
    assert.equal(sha(files[i].bytes), files[i].sha256)
  }
  const comparisons = []
  assert.equal(pairs.length, (scene.edits.length * n) / 2)
  for (const [k, { kind, region: r }] of scene.edits.entries()) {
    for (let a = 0; a < n; a++) {
      const b = a | (1 << k)
      if (b === a) continue
      const pair = pairs.find((q) => q.kind === kind && q.a === a && q.b === b)
      assert.ok(pair)
      const img = Buffer.alloc(4 * width * height),
        u = captures[a],
        v = captures[b]
      let changed = 0,
        left = width,
        right = 0,
        top = height,
        bottom = 0
      for (let i = 0, j = 0; i < u.length; i += 3, j += 4) {
        if (u[i] === v[i] && u[i + 1] === v[i + 1] && u[i + 2] === v[i + 2]) continue
        img[j] = 255
        img[j + 1] = 190
        img[j + 2] = 96
        img[j + 3] = 245
        const x = (i / 3) % width,
          y = Math.floor(i / 3 / width)
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + 1)
        bottom = Math.max(bottom, y + 1)
        changed++
      }
      assert.ok(changed > 0 && left >= r.left && top >= r.top && right <= r.right && bottom <= r.bottom)
      assert.deepEqual({ left, top, right, bottom }, pair.bounds)
      assert.equal(changed, pair.changed)
      comparisons.push({ ...pair, mask: url(PNG.sync.write({ width, height, data: img })) })
    }
  }
  return { title, width, height, edits: scene.edits, comparisons, images: files.map((f) => url(f.bytes)) }
}
export async function sceneGallery(decks) {
  const source = await readFile(new URL('scene-review.html', import.meta.url), 'utf8')
  return source.replace('__DECKS__', () => JSON.stringify(decks).replaceAll('<', '\\u003c'))
}
export const sceneHTML = (study, files) => sceneGallery([sceneDeck(study, files)])
