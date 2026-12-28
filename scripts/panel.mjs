import { randomUUID } from 'node:crypto'
import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { hostSource, photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import nacl from 'tweetnacl'
import { proofCodec } from '../adapters/retouch-proof.mjs'
import { makeWire } from '../adapters/wire.mjs'
import { layout } from '../core/batch.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { outlineGeometry } from '../core/drawing/outline.mjs'
import { strokeGeometry, widths, validTrial } from '../core/drawing/stroke.mjs'
import { dpapi, pluginId, pluginData, port, profile, panelIdentity, runtime } from '../adapters/identity.mjs'
import { projectStore } from '../adapters/store.mjs'
import { ensure } from '../core/contracts.mjs'

const args = process.argv.slice(2)
const live = args.at(-1) === '--live'
if (live) args.pop()
const [cmd, arg, pixels = 'none', extra] = args
const edition = ['--export-resume', '--export-retouch', '--export-live', '--export-checkpoint'].includes(
  extra
)
const project = extra === '--project'
const retouch = extra === '--retouch'
const outlines = extra === '--outlines'
const brushes = extra === '--brushes' || (outlines && args[4] === '--brushes')
const pathFill = outlines || brushes || extra === '--paths'
const paint = pathFill || extra === '--paint'
const documents = extra === '--documents' || paint
const save = (path, content) => writeFile(path, content, { flag: 'wx' })
const source = (filename) => readFile(new URL('../' + filename, import.meta.url), 'utf8')
async function build() {
  if (project) ensure(arg === 'studio' && pixels === 'region' && !live)
  const store = retouch || edition || project ? null : await projectStore(arg)
  if (edition) ensure(!live && pixels === 'none')
  if (retouch)
    ensure(
      !live && pixels === 'region' && (args.length === 4 || (args.length === 5 && args[4] === '--disconnect'))
    )
  ensure(
    ['none', 'region', 'full'].includes(pixels) &&
      (extra === undefined || project || documents || retouch || edition) &&
      (!live || paint) &&
      args.length <= (edition ? 6 : (outlines && brushes) || retouch ? 5 : 4)
  )
  const id = 'bridge-' + randomUUID()
  const dir = join(runtime, id)
  const panel = join(dir, 'panel')
  const keys = nacl.box.keyPair()
  const server = Buffer.from(keys.publicKey).toString('hex')
  const sealed = await dpapi('protect', keys.secretKey)
  await mkdir(dir)
  await mkdir(panel)
  let program, signature, editionConfig, editionTag
  if (edition) {
    const { prepareExport } = await import('./prepare-export.mjs')
    const { seal } = await import('../adapters/edition.mjs')
    editionConfig = await prepareExport(dir, extra, arg, args.slice(4))
    editionTag = seal(keys.secretKey, 'build', { id, program: editionConfig })
    await save(join(dir, 'edition.json'), JSON.stringify(editionConfig))
  }
  if (retouch) {
    const { prepareRetouch } = await import('./prepare-retouch.mjs')
    const { sign } = await import('../adapters/retouch-store.mjs')
    program = await prepareRetouch(arg, panel, args[4] === '--disconnect')
    signature = sign(keys.secretKey, { id, program })
    await save(join(dir, 'retouch.json'), JSON.stringify(program))
  }
  keys.secretKey.fill(0)
  await save(join(dir, 'server.dpapi'), sealed)
  await save(
    join(dir, 'profile.json'),
    JSON.stringify({
      id,
      run: arg,
      pixels,
      server,
      documents,
      paint,
      pathFill,
      brushes,
      outlines,
      retouch: signature,
      edition: editionTag,
      ...(project ? { project: true } : {}),
    })
  )
  const manifest = {
    manifestVersion: 5,
    id: pluginId,
    name: project
      ? 'PS Atelier Studio'
      : edition
        ? 'PS Atelier Export'
        : retouch
          ? 'PS Atelier Retouch'
          : paint
            ? 'PS Atelier Paint'
            : documents
              ? 'PS Atelier Workspace'
              : 'PS Atelier Reader',
    version: '0.33.0',
    main: 'index.html',
    host: [{ app: 'PS', minVersion: '25.9.0', data: { apiVersion: 2 } }],
    entrypoints: [
      {
        type: 'panel',
        id: 'atelierReader',
        label: {
          default: project
            ? 'PS Atelier · Studio'
            : edition
              ? 'PS Atelier · Export'
              : retouch
                ? 'PS Atelier · Retouch'
                : documents
                  ? 'PS Atelier · Workspace'
                  : 'PS Atelier · Reader',
        },
        minimumSize: { width: 220, height: paint ? 225 : 165 },
      },
    ],
    requiredPermissions: { network: { domains: ['ws://localhost:' + port] } },
  }
  const { brandPanel } = await import('./brand.mjs')
  await brandPanel(manifest, (name, bytes) => save(join(panel, name), bytes))
  const config = {
    id,
    plugin: pluginId,
    port,
    pixels,
    server,
    project,
    retouch: program,
    edition: editionConfig,
    target: store?.target.replaceAll('\\', '/'),
    documents,
    paint,
    live,
    pathFill,
    brushes,
    outlines,
    ...(documents || retouch || edition || project
      ? {
          dataByHost: Object.fromEntries(
            await Promise.all(
              photoshopVersions.map(async (v) => [v, (await pluginData(v)).replaceAll('\\', '/')])
            )
          ),
        }
      : {}),
  }
  const bundle = [
    'const config=' + JSON.stringify(config) + ';',
    hostSource,
    'const nacl={}; (function(self,module){',
    await source('node_modules/tweetnacl/nacl-fast.js'),
    '})({crypto:crypto},{exports:nacl});',
    makeWire.toString(),
    retouch ? proofCodec.toString() : '',
    project
      ? await source('apps/uxp/studio.js')
      : edition
        ? await source('apps/uxp/export.js')
        : retouch
          ? await source('apps/uxp/retouch.js')
          : await source('apps/uxp/photoshop.js'),
    paint ? await source('apps/uxp/checkpoint.js') : '',
    paint ? layout.toString() : '',
    pathFill ? 'const geometry=(' + pathGeometry.toString() + ')();' : '',
    pathFill || project ? await source('apps/uxp/paths.js') : '',
    ...(outlines
      ? [
          'const compileOutline=(function(module,document,window,alert){',
          await source('node_modules/clipper-lib/clipper.js'),
          'return (' +
            outlineGeometry.toString() +
            ')(geometry,module.exports,s=>hex(nacl.hash(Uint8Array.from(s,c=>c.charCodeAt(0)))));})({exports:{}});',
        ]
      : []),
    brushes ? 'const compileStroke=(' + strokeGeometry.toString() + ')(geometry);' : '',
    brushes ? widths.toString() : '',
    brushes ? validTrial.toString() : '',
    brushes ? await source('apps/uxp/brush.js') : '',
    brushes ? 'const brushes=brushController();' : '',
    paint ? await source('apps/uxp/jobs.js') : '',
    paint || retouch || project ? await source('apps/uxp/live.js') : '',
    paint ? await source('apps/uxp/live-paint.js') : '',
    paint ? await source('apps/uxp/paint.js') : '',
    documents ? await source('apps/uxp/documents.js') : '',
    await source('apps/uxp/panel.js'),
  ].join('\n')
  new Function(bundle)
  await save(join(panel, 'manifest.json'), JSON.stringify(manifest, null, 2))
  if (retouch || edition || project)
    await save(
      join(panel, 'index.html'),
      (await source('apps/uxp/index.html')).replace(
        'A0-manual.psd · RGB 8 位',
        project ? 'Studio · 本地工程副本' : edition ? '仅核验指定 PSD 和 PNG' : 'A1 · 隔离副本 · 高光与发梢'
      )
    )
  else await copyFile(new URL('../apps/uxp/index.html', import.meta.url), join(panel, 'index.html'))
  await save(join(panel, 'main.js'), bundle)
  console.log(id)
}
async function pair() {
  const { dir, info } = await profile(arg)
  const matches = (await Promise.all(photoshopVersions.map((v) => panelIdentity(info, v)))).filter(Boolean)
  ensure(matches.length === 1, 'STALE_BINDING')
  await save(join(dir, 'panel.pub'), JSON.stringify(matches[0]))
  console.log('Paired ' + info.id)
}
try {
  if (cmd === 'build') await build()
  else if (cmd === 'pair') await pair()
  else throw Error()
} catch (error) {
  if (process.env.DEBUG_ATELIER) console.error(error)
  console.error(
    'Panel setup failed. Check Windows user, approved source, loaded plugin and existing pairing. Pins cannot be overwritten.'
  )
  process.exitCode = 1
}
