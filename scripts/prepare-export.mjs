// Resolve one trusted saved version at build time. No path selectors in MCP.
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { credentials, runtime } from '../adapters/identity.mjs'
import { readSmall, local } from '../adapters/store.mjs'
import { decodeEdition, sha, maxBytes } from '../adapters/edition.mjs'
import { ensure } from '../core/contracts.mjs'

export async function prepareExport(dir, kind, id, params) {
  let source
  if (kind === '--export-resume') {
    ensure(
      /^lab-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) &&
        params.length === 2 &&
        params.every((v) => /^[0-9a-f]{64}$/.test(v))
    )
    const path = join(runtime, id)
    await local(path)
    const load = (file, max = 65536) => readSmall(join(path, file), max)
    const log = JSON.parse(await load('report.json'))
    ensure(log.status === 'captured' && log.undo && log.redo && log.reopened && log.originalsIntact)
    const plan = JSON.parse(await load('plan.json'))
    const previous = await load('source.psd', maxBytes)
    source = await load('sample.psd', maxBytes)
    ensure(!plan.expression && sha(previous) === params[0] && sha(source) === params[1], 'STALE_REVISION')
    const { readResume, confirmResume } = await import('./resume.mjs')
    confirmResume(readResume(previous), readResume(source), plan)
  } else if (kind === '--export-retouch') {
    ensure(!params.length)
    const opt = await credentials(id, 'region', false, false, true)
    const { retouchLedger } = await import('../adapters/retouch.mjs')
    const { versions, frozen } = await retouchLedger(opt).load()
    ensure(!frozen && versions.length === 3, 'CHECKPOINT_INVALID')
    source = await readSmall(join(opt.data, 'Atelier-' + id.slice(7) + '-2.psd'), maxBytes)
    ensure(sha(source, 'sha512') === versions.at(-1).revision, 'STALE_REVISION')
  } else if (kind === '--export-checkpoint') {
    ensure(params.length === 2)
    const opt = await credentials(id, 'none', true, true)
    source = await opt.work.exportSource(...params)
  } else {
    ensure(kind === '--export-live' && params.length === 1)
    const { auditLive } = await import('./audit-live.mjs')
    source = (await auditLive(id, params[0], { includeSource: true, forExport: true })).bytes
  }
  const { program, png } = decodeEdition(source)
  await writeFile(join(dir, 'source.psd'), source, { flag: 'wx', flush: true })
  return { ...program, digests: { psd: sha(source, 'sha512'), png: sha(png, 'sha512') }, kind: kind.slice(9) }
}
