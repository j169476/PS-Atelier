import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { checkSource, docPairs, required } from '../scripts/public-source.mjs'

test('both languages link to each other and agree on examples, tools and external references', async () => {
  const examples = (text) => text.match(/^```[^\n]*\n[\s\S]*?^```/gm) ?? []
  const tools = (text) => [...new Set(text.match(/\bps_[a-z_]+\b/g))].sort()
  const references = (text) => (text.match(/\]\(https?:\/\/[^)]+\)/g) ?? []).sort()
  for (const [zh, en] of docPairs) {
    const a = await readFile(zh, 'utf8')
    const b = await readFile(en, 'utf8')
    assert.ok(a.includes('[English](' + basename(en) + ')'), zh)
    assert.ok(b.includes('[简体中文](' + basename(zh) + ')'), en)
    assert.deepEqual(examples(a), examples(b), zh + ' examples')
    assert.deepEqual(tools(a), tools(b), zh + ' tools')
    assert.deepEqual(references(a), references(b), zh + ' references')
  }
})

test('release filter requires the public skills, license and source documents', async () => {
  for (const path of required) checkSource(path, await readFile(path))
  const pkg = JSON.parse(await readFile('package.json'))
  const lock = JSON.parse(await readFile('package-lock.json'))
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.version, lock.version)
  assert.equal(pkg.version, lock.packages[''].version)
})

test('release filter rejects media, unlisted skills, generated data and non-text blobs', () => {
  for (const path of [
    'assets/a.png',
    'core/a.jpg',
    'test/a.abr',
    'probe/panel/a.svg',
    'docs/notes.md',
    'skills/custom/SKILL.md',
    'runtime/view.html',
    'scripts/../x.js',
    'skills/ps-workbench/other.md',
    'scripts/node_modules/x.js',
  ]) {
    assert.throws(() => checkSource(path, Buffer.from('text')))
  }
  assert.throws(() => checkSource('core/x.mjs', Buffer.from([255, 0])))
  assert.throws(() => checkSource('scripts/x.mjs', Buffer.from('data:image/png;base64,' + 'A'.repeat(26))))
  assert.throws(() => checkSource('README.md', Buffer.from('!' + '[alt](file.jpg)')))
  assert.throws(() => checkSource('scripts/x.html', Buffer.from('<' + 'svg />')))
  checkSource('scripts/x.mjs', Buffer.from("export const label = 'test'"))
})
