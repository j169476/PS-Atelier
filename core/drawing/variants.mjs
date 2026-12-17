// Bundled into Live as well as used by the compiler and independent reader.
// Painting order is bottom up. Slots start with the visible default.
export function variantViews({ expressions, lights }, groups) {
  const slots = [...expressions, ...lights]
  if (
    expressions.length !== 3 ||
    lights.length !== 2 ||
    new Set(slots).size !== 5 ||
    !Array.isArray(groups) ||
    new Set(groups.map((g) => g.name)).size !== groups.length ||
    groups.some((g) => g.compare) ||
    slots.some(
      (name, i) =>
        typeof name !== 'string' ||
        !name.trim() ||
        groups.find((g) => g.name === name)?.hidden !== (i !== 0 && i !== 3)
    )
  )
    throw Error('INVALID_VARIANT_GROUPS')
  return lights.flatMap((light, j) =>
    expressions.map((expression, i) => ({
      name: expression + ' / ' + light,
      hide: [...(i ? [expressions[0]] : []), ...(j ? [lights[0]] : [])],
      show: [...(i ? [expression] : []), ...(j ? [light] : [])],
    }))
  )
}

export function checkRig({ width, height, groups, layers, variants }) {
  const { expressions, lights, anchors, regions, frozen, accessory } = variants
  variantViews(variants, groups)
  const check = (ok) => {
    if (!ok) throw Error('INVALID_RIG')
  }
  const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom
  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  const unique = (xs) => new Set(xs.map((x) => x.name)).size === xs.length
  check(unique(anchors) && unique(layers) && anchors.length > 0 && regions.length > 0 && frozen.length > 0)
  for (const [i, r] of regions.entries()) check(!regions.slice(0, i).some((b) => overlaps(r, b)))
  for (const { x, y } of anchors) check(x >= 0 && x < width && y >= 0 && y < height)
  for (const r of [...regions, ...frozen, accessory.bounds]) {
    check(
      r.left >= 0 &&
        r.top >= 0 &&
        r.right <= width &&
        r.bottom <= height &&
        r.left < r.right &&
        r.top < r.bottom
    )
  }
  for (const r of frozen) check(![...regions, accessory.bounds].some((b) => overlaps(r, b)))
  check(!regions.some((r) => overlaps(r, accessory.bounds)))
  let offset = 0,
    found = false
  for (const group of groups) {
    const items = layers.slice(offset, offset + group.count)
    check(items.length === group.count && items.length > 0)
    offset += group.count
    for (const { bounds: b, name } of items) {
      check(
        b.left >= 0 &&
          b.top >= 0 &&
          b.left < b.right &&
          b.top < b.bottom &&
          b.right <= width &&
          b.bottom <= height
      )
      const fits = (r) => inside(r, b.left, b.top) && inside(r, b.right - 1, b.bottom - 1)
      if (expressions.includes(group.name)) check(regions.some(fits))
      if (name === accessory.layer) {
        check(!group.hidden && ![...expressions, ...lights].includes(group.name) && fits(accessory.bounds))
        found = true
      }
    }
  }
  check(found && offset === layers.length)
}

// Independent of Photoshop's visibility flags. Verify all three pairs in each
// light and require a real change inside every nominated expression region.
export function checkExpressionScope({ width, height, variants: { regions }, frames }) {
  const pairs = []
  if (frames.length !== 6 || frames.some((f) => f.length !== width * height * 3))
    throw Error('INVALID_FRAMES')
  for (const offset of [0, 3])
    for (let a = offset; a < offset + 2; a++)
      for (let b = a + 1; b < offset + 3; b++) {
        const counts = regions.map(() => 0)
        let changed = 0
        for (let i = 0, p = 0; i < width * height; i++, p += 3) {
          const u = frames[a],
            v = frames[b]
          if (u[p] === v[p] && u[p + 1] === v[p + 1] && u[p + 2] === v[p + 2]) continue
          const x = i % width,
            y = Math.floor(i / width)
          const k = regions.findIndex((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom)
          if (k < 0) throw Error('EXPRESSION_SPILL ' + x + ',' + y)
          counts[k]++
          changed++
        }
        if (counts.includes(0)) throw Error('MISSING_EXPRESSION_CHANGE')
        pairs.push({ a, b, changed, counts })
      }
  return pairs
}
