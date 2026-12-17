import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import nacl from 'tweetnacl'
import { profileName, sha } from '../adapters/edition.mjs'

// Execute the exact bundled controller against a small document collection.
// A changed or preexisting tab must never receive closeWithoutSaving.
const script = await readFile(new URL('../apps/uxp/export.js', import.meta.url), 'utf8')
const make = new Function('require', 'nacl', 'hex', 'console', script + ';return exportController')
async function reopen(fault) {
  const bytes = Buffer.from('fixture'),
    pixels = Buffer.from([12, 34, 56])
  const exportId = randomUUID()
  const file = { isFile: true, nativePath: '/plugin/Proof-' + exportId + '.psd', read: async () => bytes }
  const calls = []
  const folder = {
    nativePath: '/plugin',
    getEntry: async () => file,
    createFile: async () => ({ write: async () => {} }),
  }
  const base = {
    id: 1,
    saved: false,
    activeHistoryState: { id: 5 },
    closeWithoutSaving: () => calls.push('original'),
  }
  const doc = {
    id: 2,
    saved: true,
    activeHistoryState: { id: 1 },
    path: file.nativePath,
    mode: 'RGBColorMode',
    artboards: [],
    bitsPerChannel: 'bitDepth8',
    colorProfileName: profileName,
    width: 1,
    height: 1,
    layers: [{ kind: 'pixel', name: 'Ink', visible: true }],
    pathItems: [],
    async closeWithoutSaving() {
      calls.push('proof')
      app.documents.pop()
      app.activeDocument = base
      if (fault === 'original') base.activeHistoryState.id++
    },
  }
  const app = {
    documents: [base],
    activeDocument: base,
    open: async () => {
      calls.push('open')
      if (fault === 'existing') return base
      app.activeDocument = doc
      app.documents.push(doc)
      if (fault === 'boards') doc.artboards.push({})
      if (fault === 'gamut') doc.colorProfileName = 'Adobe RGB (1998)'
      if (fault === 'mode') doc.bitsPerChannel = 'bitDepth16'
      if (fault === 'layers') doc.layers[0].visible = false
      if (fault === 'paths') doc.pathItems.push({})
      return doc
    },
  }
  const core = { executeAsModal: async (fn) => fn({}) }
  const imaging = {
    getPixels: async () => ({
      level: 0,
      imageData: {
        width: 1,
        height: 1,
        colorProfile: profileName,
        components: 4,
        async getData() {
          if (fault === 'history') doc.activeHistoryState.id++
          if (fault === 'switch') app.activeDocument = base
          if (fault === 'unsaved') doc.saved = false
          return [...pixels, fault === 'alpha' ? 254 : 255]
        },
        dispose() {
          calls.push('dispose')
        },
      },
    }),
  }
  const uxp = { storage: { formats: { binary: 'binary' } }, host: { version: '25.9.0' } }
  const p = {
    width: 1,
    height: 1,
    paths: 0,
    tree: [{ name: 'Ink', hidden: false }],
    digests: { psd: sha(bytes, 'sha512') },
    composite: sha(pixels, 'sha512'),
  }
  if (fault === 'bytes') bytes[0] ^= 1
  if (fault === 'pixels') pixels[0] ^= 1
  const controller = make(
    (id) => (id === 'uxp' ? uxp : { app, core, imaging }),
    nacl,
    (b) => Buffer.from(b).toString('hex'),
    { warn() {} }
  )
  const run = controller({ edition: p, data: '/plugin' }, folder)
  const result = await run('request', { exportId, op: 'edition', format: 'psd' }, () => true)
  return { calls, result }
}

test('panel only closes its freshly opened, unchanged proof and checks the original history', async () => {
  const { calls, result } = await reopen()
  assert.equal(result.proof.reopened, true)
  assert.deepEqual(calls, ['open', 'dispose', 'proof'])
  for (const key of ['bytes', 'existing', 'history', 'unsaved', 'switch']) {
    const { calls, result } = await reopen(key)
    assert.equal(result.error, 'UNVERIFIED', key)
    assert.deepEqual(calls, key === 'bytes' ? [] : key === 'existing' ? ['open'] : ['open', 'dispose'], key)
  }
})

test('untrusted structure, transparency, pixel or history changes reject the proof', async () => {
  for (const key of ['boards', 'gamut', 'mode', 'layers', 'paths', 'alpha', 'pixels', 'original']) {
    const { calls, result } = await reopen(key)
    assert.equal(result.error, 'UNVERIFIED', key)
    assert.equal(result.proof, undefined)
    assert.deepEqual(
      calls,
      ['boards', 'gamut', 'mode', 'layers', 'paths'].includes(key)
        ? ['open', 'proof']
        : ['open', 'dispose', 'proof'],
      key
    )
  }
})
