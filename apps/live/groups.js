// Group contiguous runs of newly painted layers. The plan is in painting order
// (bottom first), Photoshop returns top first. Never group the white background.
function groupLayout(study, ids) {
  check(ids.length === study.layers.length + 1 && new Set(ids).size === ids.length)
  const order = ids.slice(0, -1).reverse()
  let offset = 0
  const groups = study.groups.map(({ name, count, compare, hidden }) => {
    const items = study.layers
      .slice(offset, offset + count)
      .map((layer, i) => ({
        name: layer.name,
        id: order[offset + i],
        bounds: layer.bounds,
      }))
      .reverse()
    check(items.length === count && count > 0)
    offset += count
    return { name, items, compare, hidden }
  })
  check(offset === order.length)
  return groups
}

// Clear an alternate group at the next layer boundary. While it is being
// painted it is visible. The next lighting pass must never stack over it.
function finishAlternate(doc, study, i, ids, guard) {
  let end = 0
  for (const group of study.groups) {
    end += group.count
    if (end !== i || !group.hidden) continue
    const layers = Array.from(doc.layers)
    check(layers.length === ids.length + 1)
    for (let k = 0; k < group.count; k++) {
      guard()
      const l = layers[k + 1]
      check(l.id === ids[k] && l.name === study.layers[i - k - 1].name && l.visible)
      l.visible = false
    }
  }
}

function checkGroups(doc, groups, background) {
  const roots = Array.from(doc.layers)
  check(
    roots.length === groups.length + 1 &&
      roots[groups.length].id === background &&
      roots[groups.length].isBackgroundLayer
  )
  for (const [i, g] of groups.entries()) {
    const l = roots[groups.length - 1 - i]
    check(l.id === g.id && l.name === g.name && l.visible === !g.hidden)
    const children = Array.from(l.layers)
    check(
      children.length === g.items.length &&
        children.every(
          (p, k) => p.id === g.items[k].id && p.name === g.items[k].name && (g.hidden || p.visible)
        )
    )
  }
}

async function arrangeGroups(doc, groups, flat, guard, lighting = false) {
  const expected = flat.slice()
  const seen = new Set(flat)
  let end = flat.length - 1
  for (const group of groups) {
    guard()
    const layers = Array.from(doc.layers)
    check(layers.length === expected.length && layers.every((p, i) => p.id === expected[i]))
    const start = end - group.items.length
    const fromLayers = layers.slice(start, end)
    const parked = lighting && group.hidden && start > 0
    check(
      start >= 0 &&
        fromLayers.every(
          (p, i) => p.id === group.items[i].id && p.name === group.items[i].name && p.visible === !parked
        )
    )
    // Recover per-layer visibility before hiding the finished parent.
    if (parked)
      for (const p of fromLayers) {
        guard()
        p.visible = true
      }
    const result = await doc.createLayerGroup({ name: group.name, fromLayers })
    guard()
    const made = doc.layers[start]
    check(made && made.id === result.id && !seen.has(made.id) && made.name === group.name)
    if (group.hidden) made.visible = false
    group.id = made.id
    seen.add(made.id)
    expected.splice(start, group.items.length, made.id)
    end = start
  }
  checkGroups(doc, groups, flat[flat.length - 1])
  check(doc.activeLayers.length === 1 && doc.activeLayers[0].id === expected[0])
  return expected
}

// Full-canvas comparison catches spill even on the opposite side of the canvas.
// Preserve only the changed rectangle for visual inspection.
function compareMaterial(before, after, width, height, items) {
  check(before.length === width * height * 3 && after.length === before.length)
  let left = width,
    top = height,
    right = 0,
    bottom = 0,
    changed = 0,
    peak = 0
  for (let i = 0; i < before.length; i += 3) {
    const delta = Math.max(
      Math.abs(before[i] - after[i]),
      Math.abs(before[i + 1] - after[i + 1]),
      Math.abs(before[i + 2] - after[i + 2])
    )
    if (!delta) continue
    const x = (i / 3) % width,
      y = Math.floor(i / (3 * width))
    if (!items.some(({ bounds: b }) => x >= b.left && x < b.right && y >= b.top && y < b.bottom))
      throw Error('画面变化超出组内图层范围')
    peak = Math.max(peak, delta)
    changed++
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  }
  if (!changed) return { changed, peak }
  const stride = 3 * (right - left),
    crop = new Uint8Array(stride * (bottom - top))
  for (let y = top; y < bottom; y++) {
    const start = 3 * (y * width + left)
    crop.set(after.subarray(start, start + stride), (y - top) * stride)
  }
  return { changed, peak, bounds: { left, top, right, bottom }, crop }
}

async function compositeRGB(doc, guard) {
  const { imaging } = require('photoshop')
  const width = doc.width,
    height = doc.height,
    profile = 'sRGB IEC61966-2.1'
  guard()
  const {
    imageData: im,
    level,
    sourceBounds: b,
  } = await imaging.getPixels({
    documentID: doc.id,
    sourceBounds: { left: 0, top: 0, right: width, bottom: height },
    componentSize: 8,
    colorSpace: 'RGB',
    colorProfile: profile,
    applyAlpha: false,
  })
  try {
    check(
      level === 0 &&
        b.left === 0 &&
        b.top === 0 &&
        b.right === width &&
        b.bottom === height &&
        im.width === width &&
        im.height === height &&
        im.colorProfile === profile &&
        [3, 4].includes(im.components)
    )
    const data = new Uint8Array(await im.getData({ chunky: true }))
    guard()
    check(data.length === width * height * im.components)
    if (im.components === 3) return data
    const rgb = new Uint8Array(width * height * 3)
    for (let i = 0, j = 0; i < data.length; i += 4) {
      check(data[i + 3] === 255)
      rgb[j++] = data[i]
      rgb[j++] = data[i + 1]
      rgb[j++] = data[i + 2]
    }
    return rgb
  } finally {
    im.dispose()
  }
}

// Never persist a hidden state. Roll back each visibility change, check
// the history stamp, then compare all RGB bytes to the same baseline.
async function reviewGroup(doc, ctx, group, groups, background, guard, baseline, ms) {
  const after = await reviewVisibility(
    doc,
    ctx,
    { name: group.name, show: [], hide: [group.name] },
    groups,
    background,
    guard,
    baseline,
    ms
  )
  return compareMaterial(baseline, after, doc.width, doc.height, group.items)
}

async function reviewVisibility(doc, ctx, view, groups, background, guard, baseline, ms) {
  const label = 'Atelier · ' + view.name
  checkGroups(doc, groups, background)
  const next = groups.map((g) => ({
    ...g,
    hidden: view.hide.includes(g.name) || (g.hidden && !view.show.includes(g.name)),
  }))
  guard()
  const token = await ctx.hostControl.suspendHistory({ documentID: doc.id, name: label })
  check(token != null && token !== 4294967295)
  let after
  try {
    guard()
    const roots = Array.from(doc.layers)
    for (const [index, g] of next.entries()) {
      if (g.hidden === groups[index].hidden) continue
      guard()
      const layer = roots[groups.length - 1 - index]
      check(layer.id === g.id && layer.name === g.name && layer.visible === g.hidden)
      layer.visible = !g.hidden
    }
    await liveFrame(doc, guard, ms)
    checkGroups(doc, next, background)
    after = await compositeRGB(doc, guard)
  } finally {
    await ctx.hostControl.resumeHistory(token, false)
  }
  guard()
  checkGroups(doc, groups, background)
  await liveFrame(doc, guard, 0)
  const restored = await compositeRGB(doc, guard)
  check(restored.length === baseline.length)
  for (let i = 0; i < baseline.length; i++) if (restored[i] !== baseline[i]) throw Error('对照后画面未恢复')
  return after
}
