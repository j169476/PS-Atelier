// Build a local comparison of bounded MCP samples. Keep images out of the source tree.
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtime } from '../adapters/identity.mjs'
import { local } from '../adapters/store.mjs'
import { checkBrushes } from './check-brush-library.mjs'

export async function reviewPage(entries) {
  const html = await readFile(new URL('./brush-review.html', import.meta.url), 'utf8')
  const json = JSON.stringify(entries).replaceAll('<', '\\u003c')
  return html.replace('<!-- DATA -->', () => json)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await local(runtime)
  const dest = await mkdtemp(join(runtime, 'swatches-'))
  const entries = {}
  await checkBrushes(process.argv[2], process.argv[3] === '--native', async (k, data, buf) => {
    entries[k] = data.rows
    await writeFile(join(dest, k + '.png'), buf, { flag: 'wx' })
  })
  const file = join(dest, 'Brushes.html')
  await writeFile(file, await reviewPage(entries), { flag: 'wx' })
  console.log(file)
}
