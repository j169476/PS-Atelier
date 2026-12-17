import assert from 'node:assert/strict'

// Each pair lists the Chinese reading copy and the English page, in that order.
const guides = [
  'README.md',
  'CHANGELOG.md',
  'SECURITY.md',
  'THIRD_PARTY_NOTICES.md',
  'docs/REGION.md',
  'docs/STUDIO.md',
  'docs/BRUSHES.md',
  'docs/WORKFLOW.md',
  'docs/RELEASING.md',
]
const skills = [
  'skills/ps-workbench/SKILL.md',
  'skills/ps-workbench/operations.md',
  'skills/ps-workbench/recovery.md',
  'skills/ps-workbench/brush-selection.md',
  'skills/ps-trace-layers/SKILL.md',
]
const skillPairs = skills.map((en) => [en.replace(/\.md$/, '.zh-CN.md'), en])
export const skillFiles = skillPairs.flat()
export const docPairs = [...guides.map((zh) => [zh, zh.replace(/\.md$/, '.en.md')]), ...skillPairs]
export const required = ['LICENSE', 'package.json', 'package-lock.json', ...docPairs.flat()]
const exact = new Set([
  ...required,
  '.gitignore',
  '.gitattributes',
  '.prettierrc.json',
  'probe/panel/manifest.json',
])
const source =
  /^(?:core|adapters|apps|scripts|probe|test)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:mjs|js|html|ps1|py)$/
const hidden = /(?:^|\/)(?:\.|assets|runtime|research|node_modules|local|private|generated)(?:[./]|$)/i
const media =
  /data:image\/[-+.\w]+(?:;[^,'"\s]*)?,[A-Za-z0-9+/=%]{8}|(?:iVBORw0KGgo|\/9j\/4[A-Za-z]|R0lGOD|UklGR|OEJQUw)[A-Za-z0-9+/=]{16}|[A-Za-z0-9+/]{220}/i
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[a-z0-9]{28,}|github_pat_[a-z0-9_]{40,}/i
export function checkSource(path, bytes) {
  assert.ok(exact.has(path) || (source.test(path) && !hidden.test(path)), 'Unexpected file ' + path)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  assert.ok(!text.includes('\0') && !media.test(text) && !secret.test(text), 'Check content of ' + path)
  if (path.endsWith('.md') || path.endsWith('.html'))
    assert.ok(
      !/<svg\b|!\[[^\]]*\]\s*[(\[]|<img\s+[^>]*src\s*=\s*["'][^"']+/i.test(text),
      'Static image in ' + path
    )
}
