import { parseArgs } from 'node:util'
import { mockReader } from '../../adapters/mock.mjs'
import { encode, serve } from './server.mjs'

try {
  const {
    values: {
      backend,
      pixels,
      run,
      photoshop,
      pair,
      documents,
      paint,
      before,
      after,
      shelf,
      native,
      workspace,
    },
  } = parseArgs({
    options: {
      backend: { type: 'string', default: 'mock' },
      pixels: { type: 'string', default: 'none' },
      run: { type: 'string' },
      workspace: { type: 'string' },
      photoshop: { type: 'string' },
      pair: { type: 'string' },
      before: { type: 'string' },
      after: { type: 'string' },
      shelf: { type: 'string' },
      native: { type: 'boolean', default: false },
      documents: { type: 'boolean', default: false },
      paint: { type: 'boolean', default: false },
    },
  })
  if (!['none', 'region', 'full'].includes(pixels)) throw Error()
  if (workspace !== undefined && (backend !== 'atelier' || !workspace)) throw Error()
  if ((documents || paint) && backend !== 'panel') throw Error()
  if (
    shelf !== undefined &&
    (!/^[a-z][a-z0-9_-]{0,31}$/.test(shelf) || !['project', 'brushes', 'atelier'].includes(backend))
  )
    throw Error()
  if (native && !['brushes', 'atelier'].includes(backend)) throw Error()
  let host, protocol
  if (backend !== 'study' && (before !== undefined || after !== undefined)) throw Error()
  if (backend === 'atelier' && pixels === 'region' && run && pair === undefined && photoshop === undefined) {
    const { folioProtocol } = await import('../../adapters/folio.mjs')
    protocol = await folioProtocol(run, { slot: shelf, native, workspace })
    host = {}
  } else if (
    backend === 'brushes' &&
    pixels === 'region' &&
    pair === undefined &&
    run === undefined &&
    photoshop === undefined &&
    (native || shelf)
  ) {
    host = {}
  } else if (
    backend === 'study' &&
    before &&
    after &&
    run === undefined &&
    photoshop === undefined &&
    pair === undefined
  ) {
    const { studyReader } = await import('../../adapters/study.mjs')
    host = await studyReader(before, after)
  } else if (backend === 'project' && pair && run && pixels === 'region' && photoshop === undefined) {
    const { credentials } = await import('../../adapters/identity.mjs')
    const { createBridge } = await import('../../adapters/bridge.mjs')
    const { studioProtocol } = await import('../../adapters/studio.mjs')
    const options = await credentials(pair, pixels, false, false, false, false, true)
    host = await createBridge(options, { write: 100000, silence: 60000 })
    try {
      protocol = await studioProtocol(options, host, run)
    } catch (e) {
      await host.close()
      throw e
    }
  } else if (
    backend === 'export' &&
    pair &&
    pixels === 'none' &&
    run === undefined &&
    photoshop === undefined
  ) {
    const { credentials } = await import('../../adapters/identity.mjs')
    const { createBridge } = await import('../../adapters/bridge.mjs')
    const { exportProtocol } = await import('../../adapters/export.mjs')
    const options = await credentials(pair, pixels, false, false, false, true)
    host = await createBridge(options, { write: 40000 })
    protocol = exportProtocol(options, host)
  } else if (backend === 'mock' && run === undefined && photoshop === undefined && pair === undefined)
    host = mockReader()
  else if (
    backend === 'retouch' &&
    pair &&
    run === undefined &&
    photoshop === undefined &&
    pixels !== 'full'
  ) {
    const { credentials } = await import('../../adapters/identity.mjs')
    const { createBridge } = await import('../../adapters/bridge.mjs')
    const { retouchProtocol } = await import('../../adapters/retouch.mjs')
    const options = await credentials(pair, pixels, false, false, true)
    host = await createBridge(options)
    protocol = retouchProtocol(options, host, encode)
  } else if (backend === 'panel' && pair && run === undefined && photoshop === undefined) {
    const { credentials } = await import('../../adapters/identity.mjs')
    const { createBridge } = await import('../../adapters/bridge.mjs')
    host = await createBridge(await credentials(pair, pixels, documents || paint, paint))
  } else if (backend === 'photoshop' && run && photoshop && pair === undefined) {
    const { photoshopReader } = await import('../../adapters/photoshop.mjs')
    host = await photoshopReader(run, photoshop)
  } else throw Error()
  try {
    if (backend !== 'atelier' && (shelf || native)) {
      const { brushProtocol } = await import('../../adapters/brushes.mjs')
      protocol = brushProtocol({ slot: shelf, native, project: protocol })
    }
    await serve(host, pixels, protocol)
  } catch (error) {
    await host.close?.()
    throw error
  }
} catch {
  console.error('PS Atelier failed to start. Check the backend, local source, pairing and pixel policy.')
  process.exitCode = 1
}
