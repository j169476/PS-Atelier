import { readFile } from 'node:fs/promises'
import { colorPNG, verifyPNG, profileHash, sha } from '../adapters/edition.mjs'
import assert from 'node:assert/strict'

export function variantFiles({ audit, captures, document }) {
  const { width, height, views } = audit
  const profile = Buffer.from(document.imageResources.iccProfile)
  assert.equal(sha(profile), profileHash)
  const expected = audit.scene ? 2 ** audit.scene.edits.length : 6
  assert.ok(expected >= 2 && expected <= 8 && views.length === expected && captures.length === expected)
  return captures.map((frame, index) => {
    assert.equal(sha(frame), views[index].sha256)
    assert.equal(frame.length, 3 * width * height)
    const data = Buffer.alloc(width * height * 4, 255)
    for (let i = 0, j = 0; i < frame.length; i += 3, j += 4) {
      data[j] = frame[i]
      data[j + 1] = frame[i + 1]
      data[j + 2] = frame[i + 2]
    }
    const im = { data, width, height }
    const bytes = colorPNG(im, profile)
    verifyPNG(bytes, im, profile)
    return { name: views[index].name, file: 'view-' + (index + 1) + '.png', sha256: sha(bytes), bytes }
  })
}

export async function variantHTML({ title, audit }, files) {
  const template = await readFile(new URL('variant-review.html', import.meta.url), 'utf8')
  const { width, height, variants, views, pairs } = audit
  const images = files.map((x) => 'data:image/png;base64,' + x.bytes.toString('base64'))
  return template.replace('__DATA__', () =>
    JSON.stringify({ title, width, height, variants, views, pairs, images }).replaceAll('<', '\\u003c')
  )
}
