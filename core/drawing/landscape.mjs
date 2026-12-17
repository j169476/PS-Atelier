import { strokeSeed } from './guide.mjs'

const check = (v) => {
  if (!v) throw Error('INVALID_LANDSCAPE')
}
const finite = (v) => Number.isFinite(v) && Math.abs(v) <= 65536
const point = (p) => Array.isArray(p) && p.length === 2 && p.every(finite)

// Separate streams keep changes to one grove or texture local.
export function sceneStream(work, object, channel) {
  let state = strokeSeed({ work, object, stroke: 'landscape', version: '1' }, channel)
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

// A unit strip across a rectangular plank in one-point perspective.
// Interpolate in depth (reciprocal apparent width), not in screen y.
export function perspectiveStrip({ vanishing, left, right, ratio }) {
  check([vanishing, left, right].every(point) && Number.isFinite(ratio) && ratio > 0 && ratio < 1)
  const [x, y] = vanishing
  const area = (left[0] - x) * (right[1] - y) - (left[1] - y) * (right[0] - x)
  check(Math.abs(area) > 1e-6)
  return (u, v) => {
    check([u, v].every((t) => Number.isFinite(t) && t >= 0 && t <= 1))
    const k = ratio / (ratio + v * (1 - ratio))
    return [
      x + k * (left[0] - x + u * (right[0] - left[0])),
      y + k * (left[1] - y + u * (right[1] - left[1])),
    ]
  }
}

// Multi-centre clusters: each spray has its own position and direction.
// Sampling by index keeps the first n leaves stable when density increases.
export function leafSpray({ work, key, center, radii, count, angle = 0, size }) {
  check(
    point(center) &&
      point(radii) &&
      radii.every((x) => x > 0) &&
      Number.isInteger(count) &&
      count > 0 &&
      count <= 4096 &&
      finite(angle) &&
      finite(size) &&
      size > 0
  )
  const rand = sceneStream(work, key, 'centres')
  const centres = Array.from({ length: 7 }, () => [
    rand() * 1.32 - 0.66,
    rand() * 1.2 - 0.6,
    angle + rand() * 100 - 50,
  ])
  const leaves = sceneStream(work, key, 'leaves')
  return Array.from({ length: count }, () => {
    const [a, b, d] = centres[Math.floor(7 * leaves())]
    const theta = leaves() * 2 * Math.PI,
      rho = Math.sqrt(leaves())
    const u = a + 0.32 * rho * Math.cos(theta),
      v = b + 0.37 * rho * Math.sin(theta)
    const length = size * (0.48 + 0.95 * leaves())
    return {
      x: center[0] + u * radii[0],
      y: center[1] + v * radii[1],
      angle: d + 24 * u + (leaves() - 0.5) * 73,
      length,
      breadth: length * (0.24 + 0.38 * leaves()),
      light: Math.max(0, Math.min(1, 0.43 - 0.38 * v + 0.08 * u + 0.59 * (leaves() - 0.5))),
    }
  })
}

export function woodFibres({ work, key, count, knots = [] }) {
  check(
    Number.isInteger(count) &&
      count > 0 &&
      count <= 2048 &&
      Array.isArray(knots) &&
      knots.length <= 32 &&
      knots.every((p) => point(p) && p.every((v) => v >= 0 && v <= 1))
  )
  const random = sceneStream(work, key, 'wood')
  return Array.from({ length: count }, () => {
    const start = random() * 0.92,
      span = Math.min(1 - start, 0.04 + random() ** 2 * 0.82),
      row = random(),
      phase = random() * 2 * Math.PI
    const points = Array.from({ length: 33 }, (_, i) => {
      const x = start + (i * span) / 32
      let y =
        row + 0.008 * Math.sin(18 * x + phase) + 0.003 * Math.sin(51 * x + phase) + 0.0009 * (random() - 0.5)
      for (const [cx, cy] of knots) {
        const dx = (x - cx) / 0.097,
          dy = (y - cy) / 0.18
        y += Math.sign(dy) * 0.086 * Math.exp(-dx * dx - 2.1 * dy * dy)
      }
      return [x, Math.max(0, Math.min(1, y))]
    })
    return { points, ink: random(), weight: 0.2 + random() ** 2 }
  })
}
