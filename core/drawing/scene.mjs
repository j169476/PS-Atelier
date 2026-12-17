// Also embedded verbatim in the offline Live bundle. Bit i selects edit i.
// Each switch controls one optional group or two mutually exclusive groups.
export function sceneViews({ edits }, groups, width, height) {
  const check = (v) => {
    if (!v) throw Error('INVALID_SCENE')
  }
  check(Array.isArray(groups) && groups.length > 0 && !groups.some((g) => g.compare))
  check(Array.isArray(edits) && edits.length >= 1 && edits.length <= 3)
  check(new Set(edits.map((e) => e.kind)).size === edits.length)
  const names = groups.map((g) => g.name),
    seen = new Set()
  check(new Set(names).size === groups.length)
  for (const { base, alt, kind, region: r, labels } of edits) {
    check(
      ['light', 'cluster', 'focus', 'ripple'].includes(kind) && labels.length === 2 && labels[0] !== labels[1]
    )
    check(
      [r.top, r.bottom, r.left, r.right].every(Number.isInteger) &&
        r.left >= 0 &&
        r.top >= 0 &&
        r.left < r.right &&
        r.top < r.bottom &&
        r.right <= width &&
        r.bottom <= height
    )
    check((base === null) === (kind === 'cluster'))
    for (const n of base === null ? [alt] : [base, alt]) {
      check(!seen.has(n) && groups[names.indexOf(n)]?.hidden === (n === alt))
      seen.add(n)
    }
    if (base !== null) check(names.indexOf(base) === names.indexOf(alt) + 1)
  }
  return Array.from({ length: 2 ** edits.length }, (_, i) => {
    const active = edits.filter((e, k) => i & (1 << k))
    return {
      name: edits.map((e, k) => e.labels[(i >> k) & 1]).join(' · '),
      hide: active.map((e) => e.base).filter((n) => n !== null),
      show: active.map((e) => e.alt),
    }
  })
}
