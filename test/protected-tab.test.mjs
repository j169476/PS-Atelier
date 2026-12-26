import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { hostSource } from '../core/drawing/photoshop-host.mjs'
import { randomUUID } from 'node:crypto'

test('unrelated tab stops even a new document before modal entry or file creation', async () => {
  const src = await readFile(new URL('../apps/uxp/documents.js', import.meta.url), 'utf8')
  const create = new Function('require', 'readPhotoshop', hostSource + src + '\nreturn createDocuments')
  const request = { id: randomUUID(), instance: randomUUID() }
  let modal = false
  const panel = create(
    (id) =>
      id === 'uxp'
        ? { host: { version: '25.9.0' } }
        : {
            app: { documents: [{}, {}] },
            core: {
              executeAsModal() {
                modal = true
              },
            },
          },
    async () => ({ docs: [{}] })
  )({ documents: true })
  await panel.read(request)
  const result = await panel.change(
    request,
    { op: 'document', action: 'new', origin: 'new', workKey: randomUUID() },
    () => true
  )
  assert.equal(result.error, 'PROTECTED')
  assert.equal(modal, false)
})
