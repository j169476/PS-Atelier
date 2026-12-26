// Operator-side enrollment only. MCP never accepts arbitrary file paths.
import {
  register,
  head,
  baseFor,
  stageHand,
  digestFile,
  readStep,
  uid,
  stamp,
} from '../adapters/folio-store.mjs'
import { resolve, join } from 'node:path'
import { readFile } from 'node:fs/promises'
const [op, id, a, b, c] = process.argv.slice(2)
const usage =
  'Use atlas PNG PLAN_JSON NEW_DIR, enroll FILE, hash FILE, open FILE SHA [ATLAS], status ID, stage ID REV SHA FILE, fork ID STEP REV or output ID EXPORT'
if (
  !['atlas', 'enroll', 'hash', 'open', 'status', 'stage', 'fork', 'output'].includes(op) ||
  !id ||
  (op === 'enroll' && a !== undefined)
) {
  console.error(usage)
  process.exitCode = 2
} else {
  let result
  if (op === 'atlas') {
    const { buildAtlas } = await import('../adapters/folio-atlas.mjs')
    result = await buildAtlas(id, a, b)
  } else if (op === 'hash') result = { sha: await digestFile(resolve(id)) }
  else if (op === 'enroll') result = await register(id, { sha: await digestFile(resolve(id)) })
  else if (op === 'open') result = await register(id, { sha: stamp.parse(a), atlas: b })
  else if (op === 'stage') result = await stageHand(id, c, a, b)
  else {
    const dir = baseFor(id),
      r = await head(dir)
    if (op === 'status')
      result = {
        projectId: id,
        revision: r.revision,
        step: r.step,
        kind: r.doc.kind,
        layers: r.doc.layers.length,
        source: r.source,
        dir,
      }
    else if (op === 'fork') {
      const from = await readStep(dir, Number(a))
      if (from.revision !== stamp.parse(b)) throw Error('STALE_STEP')
      const { fork } = await import('../adapters/folio-store.mjs')
      result = await fork(dir, from)
    } else if (op === 'output') {
      const path = join(dir, 'export-' + uid.parse(a))
      const check = JSON.parse(await readFile(join(path, 'verified.json'), 'utf8'))
      const paths = { psd: join(path, 'master.psd'), png: join(path, 'print.png') }
      if (check.sha !== (await digestFile(paths.psd)) || check.png !== (await digestFile(paths.png)))
        throw Error('UNVERIFIED')
      result = { ...check, path, paths }
    } else throw Error(usage)
  }
  console.log(JSON.stringify(result))
}
