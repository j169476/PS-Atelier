// Fixed Q05 geometry. The 3/4/5 rotation has an exact inverse. The outer
// contour uses four smooth cubic arcs. Both inner windows are straight.
export const corner = (x, y) => ({ kind: 'corner', anchor: [x, y] })
export const rect = (x, y, w, h) => ({
  closed: true,
  points: [corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)],
})
export const ellipse = {
  closed: true,
  points: [
    { kind: 'smooth', anchor: [0, -60], incoming: [-44, -60], outgoing: [44, -60] },
    { kind: 'smooth', anchor: [80, 0], incoming: [80, -33], outgoing: [80, 33] },
    { kind: 'smooth', anchor: [0, 60], incoming: [44, 60], outgoing: [-44, 60] },
    { kind: 'smooth', anchor: [-80, 0], incoming: [-80, 33], outgoing: [-80, -33] },
  ],
}
export const openCurve = {
  closed: false,
  points: [
    { kind: 'smooth', anchor: [40, 208], incoming: [40, 208], outgoing: [105, 12] },
    { kind: 'smooth', anchor: [220, 64], incoming: [155, 260], outgoing: [220, 64] },
  ],
}
export function pathCase(keep) {
  const fill = keep
    ? {
        matrix: [0.8, 0.6, -0.6, 0.8, 300, 420],
        subpaths: [ellipse, rect(-48, -18, 40, 36), rect(8, -18, 40, 36)],
        rgb: [24, 117, 145],
      }
    : {
        matrix: [-1, 0, 0, 1, 550, 350],
        subpaths: [rect(0, 0, 96, 80), rect(8, 8, 80, 64), rect(40, 24, 16, 32)],
        rgb: [198, 70, 64],
      }
  return [
    { op: 'layer.create', name: keep ? 'T18 · Smooth' : 'T18 · Corners', position: 'top' },
    { op: 'path.fill', target: 'created', keep, ...fill },
  ]
}
