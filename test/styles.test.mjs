import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { catalog, selectStyle, lookup } from '../scripts/select-style.mjs'

test('public skills contain only the two operational entries and no registered style', async () => {
  const names = await readdir(new URL('../skills/', import.meta.url))
  assert.deepEqual(names.sort(), ['ps-trace-layers', 'ps-workbench'])
  assert.deepEqual(catalog(), [])
  const req = { photoshop: true, id: 'unavailable', version: 1 }
  for (const scope of ['trace', 'split']) {
    const result = selectStyle({ ...req, scope })
    assert.deepEqual(result.selected, [
      { level: 0, id: 'ps-workbench' },
      { level: 0, id: 'ps-trace-layers' },
    ])
    assert.deepEqual(result.gaps, ['style-disabled-for-tracing'])
    assert.equal(result.settings, undefined)
  }
  const result = selectStyle({ ...req, scope: 'custom', technique: 'missing' })
  assert.deepEqual(result.selected, [{ level: 0, id: 'ps-workbench' }])
  assert.deepEqual(result.gaps, ['style-unavailable'])
})

test('extension metadata is explicit, scoped and independent of returned objects', () => {
  const fake = { id: 'example', version: 1, scope: 'test', skills: ['test'] }
  const external = lookup([fake], [])
  external.catalog()[0].skills.length = 0
  assert.deepEqual(external.catalog()[0].skills, ['test'])
  assert.deepEqual(catalog(), [])
  assert.throws(() => selectStyle({ photoshop: true, id: '../example', version: 1, scope: 'test' }))
})
