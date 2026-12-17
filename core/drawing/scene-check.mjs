import { sceneViews } from './scene.mjs'
import { verifyComposites } from './light-check.mjs'
import { blurPlane } from './optics.mjs'
import { waterKernel } from './water.mjs'

function check(ok) {
  if (!ok) throw Error('INVALID_SCENE_EVIDENCE')
}

export function checkScene({ scene, width, height, groups, layers }) {
  const views = sceneViews(scene, groups, width, height)
  const find = (kind) => scene.edits.find((e) => e.kind === kind)
  check(!!find('focus') === (scene.blur !== undefined))
  check(!!find('ripple') === (scene.water !== undefined))
  if (scene.blur !== undefined) check(Number.isInteger(scene.blur) && scene.blur >= 1 && scene.blur <= 64)
  let offset = 0
  for (const g of groups) {
    const edit = scene.edits.find((e) => g.name === e.base || g.name === e.alt)
    if (edit) {
      if (edit.kind === 'focus' || edit.kind === 'ripple') check(g.count === (edit.kind === 'focus' ? 1 : 2))
      if (edit.kind === 'ripple') check(edit.region.top === scene.water.line)
      for (const { bounds: b } of layers.slice(offset, offset + g.count)) {
        const r = edit.region
        check(b.left >= r.left && b.top >= r.top && b.right <= r.right && b.bottom <= r.bottom)
      }
    }
    offset += g.count
  }
  check(offset === layers.length)
  if (scene.water) {
    const { line, sunX, sources } = scene.water
    check(line > 0 && line < height && sunX >= 0 && sunX < width)
    check(
      sources.length === 2 && sources.every(({ x, y }) => x >= 0 && x < width && y >= 0 && y < height - line)
    )
    check(sources[0].x !== sources[1].x || sources[0].y !== sources[1].y)
    const below = groups.slice(
      0,
      groups.findIndex((g) => g.name === find('ripple').alt)
    )
    check(!below.some((g) => scene.edits.some((e) => e.base === g.name || e.alt === g.name)))
  }
  return views
}

function unpack(layer, width, height) {
  const { left, top, imageData: im } = layer
  const result = new Uint8Array(width * height * 4)
  for (let y = 0; y < im.height; y++)
    result.set(im.data.subarray(4 * y * im.width, 4 * (y + 1) * im.width), ((top + y) * width + left) * 4)
  return result
}

function matches(layer, width, height, expected, start = 0) {
  const actual = unpack(layer, width, height)
  for (let i = 0; i < actual.length; i += 4) {
    const j = i - start * width * 4
    const a = j < 0 ? 0 : expected[j + 3]
    if (
      actual[i + 3] !== a ||
      (a &&
        (actual[i] !== expected[j] || actual[i + 1] !== expected[j + 1] || actual[i + 2] !== expected[j + 2]))
    )
      throw Error('SCENE_REPLAY ' + layer.name + ' ' + i / 4)
  }
}

// Reconstruct from the lower, visible planes only. In particular the
// foreground is never a reflection source, even if it crosses the horizon.
export function composeScene(width, height, planes) {
  const out = new Uint8Array(width * height * 4).fill(255)
  for (const data of planes) {
    check(data.length === out.length)
    for (let i = 0; i < out.length; i += 4) {
      const a = data[i + 3]
      if (!a) continue
      for (let k = i; k < i + 3; k++) out[k] = Math.round(out[k] + ((data[k] - out[k]) * a) / 255)
    }
  }
  return out
}

function* lowerPlanes(groups, width, height) {
  for (const g of groups) if (!g.hidden) for (const layer of g.children) yield unpack(layer, width, height)
}

export function verifyScene({ scene, width, height, groups, frames }) {
  const views = sceneViews(scene, groups, width, height)
  const stats = verifyComposites({ width, height, groups, frames, views })
  const byName = (name) => groups.find((g) => g.name === name).children
  const pairs = []
  for (const [k, edit] of scene.edits.entries()) {
    const { kind, base, alt, region: r } = edit
    if (kind === 'focus') {
      const sharp = unpack(byName(alt)[0], width, height)
      matches(byName(base)[0], width, height, blurPlane({ width, height, data: sharp, radius: scene.blur }))
    }
    if (kind === 'ripple') {
      const { line, sunX, sources } = scene.water
      const lower = groups.slice(
        0,
        groups.findIndex((g) => g.name === alt)
      )
      const source = composeScene(width, height, lowerPlanes(lower, width, height))
      const render = waterKernel().prepare({
        width,
        height: line,
        rows: height - line,
        sunX,
        source: source.subarray(0, width * line * 4),
      })
      for (const [i, key] of [base, alt].entries()) {
        const { reflection, crests } = render(sources[i])
        matches(byName(key)[0], width, height, reflection, line)
        matches(byName(key)[1], width, height, crests, line)
      }
    }
    for (let a = 0; a < frames.length; a++) {
      const b = a | (1 << k)
      if (a === b) continue
      let changed = 0,
        left = width,
        right = 0,
        top = height,
        bottom = 0
      const old = frames[a],
        next = frames[b]
      for (let i = 0; i < old.length; i += 3) {
        if (old[i] === next[i] && old[i + 1] === next[i + 1] && old[i + 2] === next[i + 2]) continue
        const x = (i / 3) % width,
          y = Math.floor(i / 3 / width)
        if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) throw Error('SCENE_SPILL')
        changed++
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + 1)
        bottom = Math.max(bottom, y + 1)
      }
      check(changed > 0)
      pairs.push({ kind, a, b, changed, bounds: { left, top, right, bottom } })
    }
  }
  return { stats, pairs }
}
