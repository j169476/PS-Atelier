// Check the whole commit before archiving. Upload only the zip and its checksum.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSource, required } from './public-source.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 ** 2 })
const head = git('rev-parse', '--verify', 'HEAD^{commit}').toString().trim()
assert.match(head, /^[a-f0-9]{40}$/)
assert.equal(git('status', '--porcelain').length, 0, 'Commit or isolate outstanding changes first')
const rows = git('ls-tree', '-rz', head).toString().split('\0').filter(Boolean)
const paths = new Set()
const hashes = []
for (const row of rows) {
  const m = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(row)
  assert.ok(m, 'Only regular files can be published')
  hashes.push(m[1])
  paths.add(m[2])
}
const objects = execFileSync('git', ['cat-file', '--batch'], {
  cwd: root,
  input: hashes.join('\n') + '\n',
  maxBuffer: 32 * 1024 ** 2,
  windowsHide: true,
})
let pos = 0,
  i = 0
for (const path of paths) {
  const end = objects.indexOf(10, pos)
  const [sha, type, length] = objects.toString('ascii', pos, end).split(' ')
  assert.equal(type, 'blob')
  assert.equal(sha, hashes[i++])
  checkSource(path, objects.subarray(end + 1, end + 1 + Number(length)))
  pos = end + 2 + Number(length)
}
assert.equal(pos, objects.length)
for (const name of required) assert.ok(paths.has(name), 'Missing ' + name)
const pkg = JSON.parse(git('show', head + ':package.json'))
assert.equal(pkg.license, 'MIT')
assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
const prefix = 'PS-Atelier-' + pkg.version
const base = join(root, 'runtime')
await mkdir(base, { recursive: true })
const dir = await mkdtemp(join(base, 'release-' + pkg.version + '-'))
const name = prefix + '.zip'
const file = join(dir, name)
git('archive', '--format=zip', '--prefix=' + prefix + '/', '--output=' + file, head)
const sha256 = createHash('sha256')
  .update(await readFile(file))
  .digest('hex')
await writeFile(join(dir, 'SHA256SUMS.txt'), sha256 + '  ' + name + '\n', { flag: 'wx' })
console.log(JSON.stringify({ file, version: pkg.version, commit: head, files: paths.size, sha256 }))
