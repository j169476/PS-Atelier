import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { readSmall, local } from './store.mjs'
import { ensure } from '../core/contracts.mjs'
import { fingerprint } from './retouch-psd.mjs'

export const sign = (secret, value) =>
  createHmac('sha256', secret).update('PS Atelier retouch v1/').update(JSON.stringify(value)).digest('hex')
export async function retouchStore(dir, info) {
  const panel = join(dir, 'panel')
  const program = JSON.parse(await readSmall(join(dir, 'retouch.json'), 16384))
  const readBaseline = async () => {
    await local(dir)
    await local(panel)
    const bytes = await readSmall(join(panel, 'source.psd'), 64 * 1024 * 1024)
    ensure(fingerprint(bytes) === program.source, 'STALE_BINDING')
    return bytes
  }
  return { projectId: info.id, program, readBaseline }
}
