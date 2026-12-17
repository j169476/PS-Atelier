// Local developer fixture, never an MCP file argument.
import { join } from 'node:path'
import { runtime } from '../adapters/identity.mjs'
import { local, readSmall } from '../adapters/store.mjs'
import { maxBytes, sha } from '../adapters/edition.mjs'
import { readResume } from './resume.mjs'
import { qaBundle } from './resume-probe.mjs'
import assert from 'node:assert/strict'

const [pair, pin] = process.argv.slice(2)
assert.match(pair, /^bridge-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
assert.match(pin, /^[a-f0-9]{64}$/)
const dir = join(runtime, pair)
await local(runtime)
await local(dir)
const bytes = await readSmall(join(dir, 'source.psd'), maxBytes)
assert.ok(sha(bytes) === pin, 'STALE_REVISION')
const { width, height, paths, source } = readResume(bytes)
assert.ok(width >= 288 && height >= 320)
console.log(await qaBundle('bench', { width, height, paths: paths.length, source }, { 'source.psd': bytes }))
