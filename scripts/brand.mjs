import { PNG } from 'pngjs'
// A compass rose inside a broken ring, sampled at 4x for high DPI panels.
export function panelBadge(size) {
  const out = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let n = 0
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          const u = ((x + (i + 0.5) / 4) * 2) / size - 1,
            v = ((y + (j + 0.5) / 4) * 2) / size - 1
          const r = Math.hypot(u, v)
          if (
            (r > 0.68 && r < 0.8 && Math.abs(u * v) > 0.06) ||
            (Math.abs(u) ** 0.57 + Math.abs(v) ** 0.57 < 0.99 && r > 0.12)
          )
            n++
        }
      out.data.set([238, 164, 78, Math.round((255 * n) / 16)], 4 * (y * size + x))
    }
  return PNG.sync.write(out)
}
export async function brandPanel(manifest, save) {
  const icon = async (size) => {
    const path = 'compass' + size + '.png'
    await save(path, panelBadge(size))
    return [
      { width: size, height: size, path, scale: [1], theme: ['darkest', 'dark', 'light', 'lightest', 'all'] },
    ]
  }
  manifest.icons = await icon(48)
  manifest.entrypoints[0].icons = await icon(23)
}
