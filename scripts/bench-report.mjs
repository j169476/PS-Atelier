import { join } from 'node:path'
import { runtime } from '../adapters/identity.mjs'
import { readSmall } from '../adapters/store.mjs'
import assert from 'node:assert/strict'
const ids = process.argv.slice(2)
assert.ok(ids.length && ids.length === new Set(ids).size)
const stat = (list) => {
  const a = list.slice().sort((a, b) => a - b)
  assert.ok(a.every((n) => Number.isFinite(n) && n >= 0))
  return [
    (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2,
    a[Math.ceil(a.length * 0.95) - 1],
    a.at(-1),
  ]
}
const result = []
let source
for (const id of ids) {
  assert.match(id, /^lab-[0-9a-f-]{36}$/)
  const load = async (f) => JSON.parse(await readSmall(join(runtime, id, f + '.json'), 1024 * 1024))
  const { batches, rolledBack, originalsIntact, host, writes, reads, layers, status } = await load('report')
  const plan = await load('plan')
  source ??= plan.source
  assert.ok(
    status === 'captured' && batches === 100 && rolledBack && originalsIntact && source === plan.source
  )
  const data = { host, width: plan.width, height: plan.height, layers }
  for (const [k, n] of [
    [10, 34],
    [100, 33],
    [500, 33],
  ]) {
    assert.equal(writes[k].length, n)
    data['write' + k] = stat(writes[k])
  }
  for (const k of ['local', 'thumb', 'full']) {
    assert.ok(reads[k].length === 30 && reads[k].every((v) => v.bytes === reads[k][0].bytes))
    data[k] = { bytes: reads[k][0].bytes, ms: stat(reads[k].map((v) => v.ms)) }
  }
  const memory = await load('memory')
  const mib = (n) => Math.round(n / 1048576)
  for (const k of ['working', 'private']) {
    const a = memory.map((v) => v[k])
    data[k] = [a[0], stat(a)[2], a.at(-1)].map(mib)
  }
  result.push(data)
}
console.log(JSON.stringify(result, null, 2))
