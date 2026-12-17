// Collect only this one-shot plugin's fixed filenames, after it has been
// unloaded. Reruns may reuse identical bytes but never replace an output.
import assert from 'node:assert/strict'
import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { auditRange } from './audit-range.mjs'
import { rangeFixtures } from '../core/drawing/range-fixtures.mjs'

const [id] = process.argv.slice(2)
assert.match(id, /^t31-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
const dir = join(runtime, id)
await local(runtime)
await local(dir)
const plugin = 'local.psatelier.q' + id.slice(4, 17).replaceAll('-', '')
const spec = JSON.parse(await readSmall(join(dir, 'spec.json'), 2048))
assert.ok(spec.id === id && spec.plugin === plugin)
const plan = rangeFixtures().setup(spec.mode)
const src = join(
  await realpath(process.env.APPDATA),
  'Adobe',
  'UXP',
  'PluginsStorage',
  'PHSP',
  '25',
  'Developer',
  plugin,
  'PluginData'
)
await local(src)
async function copy(name, max) {
  const bytes = await readSmall(join(src, name), max)
  const path = join(dir, name)
  try {
    await writeFile(path, bytes, { flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    assert.ok(bytes.equals(await readSmall(path, max)), 'Conflicting ' + name)
  }
  return bytes
}
const receipt = JSON.parse(await readSmall(join(src, 'report.json'), 65536))
assert.equal(receipt.status, 'captured', receipt.error ?? receipt.phase)
assert.ok(receipt.originalsIntact && receipt.mode === spec.mode && receipt.host === '25.9.0')
assert.deepEqual(receipt.plan, plan)
assert.ok(Array.isArray(receipt.captures) && receipt.captures.length <= 26)
let total = 0
for (const { name, bytes } of receipt.captures) {
  assert.match(name, /^(?:last|(?:before|after)-[a-z0-9-]{1,28})$/)
  assert.ok(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 32 * 1024 * 1024)
  total += bytes
  assert.ok(total <= 96 * 1024 * 1024)
  assert.equal((await copy(name + '.bin', bytes)).length, bytes)
}
if (!spec.replay && !spec.mode.startsWith('perf'))
  await copy(spec.mode === 'large' ? 'sample.psb' : 'sample.psd', 32 * 1024 * 1024)
assert.deepEqual(JSON.parse(await copy('report.json', 65536)), receipt)
console.log(await auditRange(id))
