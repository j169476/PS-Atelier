import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { hostSource } from '../core/drawing/photoshop-host.mjs'

const src = async (name) => readFile('probe/' + name + '.js', 'utf8')
const probe = hostSource + (await Promise.all(['common', 'pixels', 'brushes', 'a0'].map(src))).join('\n')
for (const [name, count, version] of [
  ['open documents', 1, '25.9.0'],
  ['uncalibrated host', 0, '26.0.0'],
]) {
  test('refuses ' + name + ' before document creation', async () => {
    let output,
      attempted = false
    const mocks = {
      uxp: {
        host: { version, uiLocale: 'zh_CN' },
        storage: {
          localFileSystem: {
            getEntryWithUrl: async () => ({
              createFile: async () => ({
                write: (json) => {
                  output = JSON.parse(json)
                },
              }),
            }),
          },
        },
      },
      photoshop: {
        app: {
          documents: {
            length: count,
            add: () => {
              attempted = true
            },
          },
        },
        constants: { NewDocumentMode: {}, DocumentFill: {} },
        core: { executeAsModal: async (fn) => fn({}) },
      },
    }
    await runInNewContext('(async()=>{' + probe + '})()', {
      run: { id: 'mock' },
      require: (key) => mocks[key],
    })
    assert.equal(output.status, 'failed')
    assert.match(output.error, count ? /open documents/ : /needs calibration/)
    assert.equal(attempted, false)
  })
}
test('wrong document, stale layer and multi-selection cannot reach putPixels', async () => {
  let writes = 0
  const app = { documents: [{}], activeDocument: { id: 1 } }
  const put = runInNewContext((await src('pixels')) + '\nput', {
    app,
    imaging: {
      createImageDataFromBuffer() {
        writes++
      },
    },
    check(v, m) {
      if (!v) throw Error(m)
    },
  })
  await assert.rejects(put({ id: 2 }, {}), /Wrong document/)
  await assert.rejects(put({ id: 1, activeLayers: [{ id: 8 }] }, { id: 9 }), /Wrong layer/)
  await assert.rejects(put({ id: 1, activeLayers: [{ id: 8 }, { id: 9 }] }, { id: 8 }), /Wrong layer/)
  assert.equal(writes, 0)
})
test('duplicate brush names never select a tool', async () => {
  let selected = false
  const draw = runInNewContext((await src('brushes')) + '\ndraw', {
    property: async () => ({
      presetManager: [{ _obj: 'brush', name: ['硬边圆', '硬边圆', '硬边圆压力大小'] }],
    }),
    selectTool() {
      selected = true
    },
    check(v, m) {
      if (!v) throw Error(m)
    },
  })
  await assert.rejects(draw({}), /ambiguous/)
  assert.equal(selected, false)
})
