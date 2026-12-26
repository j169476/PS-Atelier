import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { hostSource } from '../core/drawing/photoshop-host.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const mode = process.argv[2] || 'inspect'
if (!['inspect', 'a0', 'link', 'calibrate'].includes(mode)) throw new Error('Unknown probe')
const id = mode + '-' + randomUUID()
const dir = path.join(root, 'runtime', id)
const files =
  mode === 'inspect'
    ? [mode]
    : mode === 'a0'
      ? ['common', 'pixels', 'brushes', 'a0']
      : mode === 'link'
        ? ['common', 'exchange', 'link']
        : ['common', mode]
const source = (
  await Promise.all(files.map((file) => readFile(path.join(root, 'probe', file + '.js'), 'utf8')))
).join('\n')
const config = { id, dir: 'file:' + dir.replaceAll('\\', '/') }
if (mode === 'link') {
  config.port = Number(process.argv[3] ?? 43185)
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535)
    throw Error('Expected loopback port')
  config.key = randomBytes(24).toString('hex')
}
const body = hostSource + '\nconst run = ' + JSON.stringify(config) + ';\n' + source
new Function('return (async function(){\n' + body + '\n})()')
await mkdir(dir, { recursive: true })
if (mode === 'link') {
  const { key, port } = config
  const panel = path.join(dir, 'panel')
  await mkdir(panel)
  await writeFile(path.join(dir, 'pair.json'), JSON.stringify({ id, key, port }), { flag: 'wx' })
  const src = path.join(root, 'probe/panel')
  const manifest = JSON.parse(await readFile(path.join(src, 'manifest.json'), 'utf8'))
  manifest.requiredPermissions = { network: { domains: ['ws://localhost:' + port] } }
  await writeFile(path.join(panel, 'manifest.json'), JSON.stringify(manifest, null, 2))
  await copyFile(path.join(src, 'index.html'), path.join(panel, 'index.html'))
  const js =
    'const pair=' +
    JSON.stringify({ port, key, onLoad: process.argv[4] === '--on-load' }) +
    ';\n' +
    (await readFile(path.join(root, 'probe/exchange.js'), 'utf8')) +
    '\n' +
    (await readFile(path.join(src, 'panel.js'), 'utf8'))
  new Function(js)
  await writeFile(path.join(panel, 'main.js'), js)
}
await writeFile(path.join(dir, 'probe.psjs'), body, { flag: 'wx' })
console.log(dir)
