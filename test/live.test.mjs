import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runInNewContext } from 'node:vm'
import { compileStudy } from '../scripts/build-live.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'
import { outlineCases } from '../scripts/outline-case.mjs'
import { strokeGeometry } from '../core/drawing/stroke.mjs'

const source = await readFile('apps/uxp/live.js', 'utf8')
const paint = await readFile('apps/uxp/live-paint.js', 'utf8')
const player = await readFile('apps/live/player.js', 'utf8')
const groups = await readFile('apps/live/groups.js', 'utf8')
const geometry = pathGeometry()
const box = { left: 10, top: 10, right: 110, bottom: 60 },
  rgb = [40, 80, 160]
const op = outlineCases()[0][1]
const { liveNib } = runInNewContext(source + ';({liveNib})')
test('progress follows length across a short span, clips to approved pixels and never erases earlier ink', () => {
  const mask = new Uint8Array(5000).fill(2)
  mask[10 * 100 + 8] = 0
  const pen = () =>
    liveNib(
      [
        [12, 20],
        [12, 20],
        [16, 20],
        [108, 20],
      ],
      [
        [0, 0],
        [0.4, 8],
        [1, 0],
      ],
      rgb,
      box,
      mask
    )
  const p = pen(),
    first = p.advance(0.5).slice(),
    last = p.advance(1)
  assert.ok(first[4 * 1040 + 3] && !first[4 * 1060 + 3])
  assert.equal(first[4 * 1008 + 3], 0)
  for (let i = 3; i < first.length; i += 4) assert.ok(first[i] <= last[i])
  assert.deepEqual(pen().advance(1), last)
  assert.throws(() =>
    liveNib(
      [
        [0, 0],
        [0, 0],
      ],
      [],
      rgb,
      box
    )
  )
})
function renderer() {
  const writes = [],
    draws = [],
    disposed = [],
    toggle = { style: {} }
  const ps = {
    imaging: {
      async createImageDataFromBuffer(bytes) {
        return {
          data: bytes.slice(),
          dispose() {
            disposed.push(1)
          },
        }
      },
      async putPixels({ documentID, layerID, imageData, replace }) {
        assert.equal(documentID, 92)
        assert.equal(layerID, 12)
        assert.equal(replace, true)
        writes.push(imageData.data)
      },
    },
    core: {
      async redrawDocument({ documentID }) {
        draws.push(documentID)
      },
    },
  }
  const api = runInNewContext(source + '\n' + paint + ';({previewStroke,liveWrite,liveFrame})', {
    require: () => ps,
    config: { live: false },
    geometry,
    document: { getElementById: () => toggle },
    setTimeout: (fn) => fn(),
  })
  return { writes, disposed, draws, toggle, ...api }
}
function preview(r, guard = () => {}, deadline = Date.now() + 10000, brush = false) {
  const stroke = {
    op: 'brush.stroke',
    target: 'created',
    keep: false,
    curve: [
      [64, 64],
      [95, 121],
      [126, 128],
      [232, 95],
    ],
    preset: 'pressure-round',
    pressure: true,
    assetRevision: '0'.repeat(128),
  }
  const { area, parts, mask } = strokeGeometry(geometry)(stroke)
  const plane = brush
    ? { ...area, parts, mask, rgb: area.brush.rgb }
    : {
        outline: {},
        rgb,
        bounds: { left: 0, top: 0, right: 512, bottom: 512 },
        mask: new Uint8Array(512 * 512).fill(1),
      }
  return r.previewStroke({ id: 92 }, { id: 12 }, brush ? stroke : op, plane, guard, deadline)
}
for (const brush of [true, false])
  test(
    'clears preview before native ' + (brush ? 'stroke' : 'fill') + ' and disposes every frame',
    async () => {
      const r = renderer()
      assert.equal(r.toggle.checked, false)
      await preview(r, undefined, undefined, brush)
      assert.ok(r.draws.length > 0 && r.draws.length <= 15)
      assert.ok(r.draws.every((v) => v === 92))
      assert.equal(r.writes.length, r.draws.length + 1)
      assert.equal(r.disposed.length, r.writes.length)
      assert.ok(r.writes.at(-2).some(Boolean))
      assert.ok(!r.writes.at(-1).some(Boolean))
    }
  )
test('skips a short lease and propagates cancellation without touching another layer', async () => {
  const r = renderer()
  await preview(r, undefined, Date.now() + 500)
  assert.equal(r.writes.length, 0)
  const fail = () => {
    throw Error('INACTIVE')
  }
  await assert.rejects(preview(r, fail), /INACTIVE/)
  assert.equal(r.disposed.length, 1)
  assert.equal(r.writes.length, 0)
  await assert.rejects(
    preview(r, () => {
      if (r.draws.length) fail()
    }),
    /INACTIVE/
  )
  assert.equal(r.writes.length, 1)
})
const line = {
  name: 'Ink',
  part: {
    closed: false,
    points: [
      { kind: 'corner', anchor: [0, 2], incoming: [0, 2], outgoing: [4, 3] },
      { kind: 'corner', anchor: [13, 18], incoming: [8, 7], outgoing: [25, 10] },
      { kind: 'corner', anchor: [52, 10], incoming: [32, 20], outgoing: [52, 10] },
    ],
  },
  rgb,
  widths: [
    [0, 0],
    [0.5, 3],
    [1, 0],
  ],
}
const spec = (...layers) => ({ title: 'Offline', width: 64, height: 64, layers })
test('packs cropped planes by index and keeps exact cubic handles on PS 25.9', () => {
  const rgba = new Uint8Array(64 * 64 * 4)
  rgba.set([16, 32, 64, 180], 4 * (64 * 7 + 2))
  rgba.set([128, 0, 0, 255], 4 * (64 * 8 + 3))
  const { study, planes } = compileStudy(spec(line, { name: 'Plate', rgba }))
  assert.deepEqual(study.layers[1].bounds, { left: 2, top: 7, right: 4, bottom: 9 })
  assert.deepEqual([...planes.get(1)], [16, 32, 64, 180, 0, 0, 0, 0, 0, 0, 0, 0, 128, 0, 0, 255])
  assert.equal(study.layers[0].part.points[1].kind, 'smooth')
  assert.deepEqual(study.layers[0].part.points[1].incoming, [8, 7])
  assert.equal(line.part.points[1].kind, 'corner')
  assert.ok(!JSON.stringify(study).includes('rgba'))
})
test('rejects filenames, empty crops, duplicate layers, out-of-bounds handles and broken profiles', () => {
  for (const x of [
    { ...line, path: 'external' },
    { name: 'Empty', rgba: new Uint8Array(16384) },
    {
      ...line,
      widths: [
        [0, 0],
        [0, 1],
        [1, 0],
      ],
    },
    {
      ...line,
      widths: [
        [0, 0],
        [1, 0],
      ],
    },
  ]) {
    assert.throws(() => compileStudy(spec(x)))
  }
  assert.throws(() => compileStudy(spec(line, line)))
  const o = structuredClone(line)
  o.part.points[1].incoming = [65, 0]
  assert.throws(() => compileStudy(spec(o)))
})
function harness(change, version = '25.9.0') {
  const nodes = {},
    app = { activeDocument: { id: 42 }, documents: [{ id: 42 }] }
  let writes = 0,
    saves = 0,
    report
  const commits = [],
    files = []
  const doc = {
    id: 43,
    mode: 'RGBColorMode',
    colorProfileName: change === 'wide' ? 'Adobe RGB (1998)' : 'sRGB IEC61966-2.1',
    bitsPerChannel: change === 'deep' ? 'bitDepth16' : 'bitDepth8',
    artboards: change === 'boards' ? [{}] : [],
    width: 64,
    height: 64,
    layers: [{ id: 1, isBackgroundLayer: true }],
    activeHistoryState: { id: 1 },
    pathItems: [],
    historyStates: [1],
    selection: {},
    get activeLayers() {
      return this.layers.slice(0, 1)
    },
    async createLayer({ name }) {
      const layer = { name, id: this.layers.length + 1, visible: true, kind: 'pixel', opacity: 100 }
      this.layers.unshift(layer)
      return layer
    },
    async createLayerGroup({ name, fromLayers }) {
      const folder = { id: 10, kind: 'group', name, visible: true, layers: fromLayers }
      this.layers.splice(0, fromLayers.length, folder)
      return folder
    },
    saveAs: {
      async psd(file) {
        files.push([file.name, doc.layers.map((l) => l.kind || 'bg')])
        saves++
        doc.saved = true
      },
    },
  }
  app.documents.add = async ({ name }) => {
    doc.name = name
    app.documents.push(doc)
    if (change === 'extra') app.documents.push({ id: 44 })
    if (change === 'replace') app.documents.splice(0, 1, { id: 45 })
    if (change === 'inactive') return doc
    app.activeDocument = doc
    return change === 'stale' ? app.documents[0] : doc
  }
  const context = {
    hostControl: {
      suspendHistory: async () => 7,
      resumeHistory: async (t, commit) => {
        commits.push(commit)
        if (!commit) doc.layers.shift()
        else {
          doc.activeHistoryState.id++
          doc.historyStates.push(1)
        }
      },
    },
  }
  const ps = {
    app,
    constants: { NewDocumentMode: {}, DocumentFill: {} },
    core: {
      executeAsModal: async (fn) => fn(context),
      async redrawDocument() {
        if (change === 'mid') app.activeDocument = { id: 42 }
      },
    },
    imaging: {
      async createImageDataFromBuffer() {
        return { dispose() {} }
      },
      async putPixels() {
        writes++
      },
    },
  }
  const folder = {
    getEntry: async () => ({ read: async () => new Uint8Array(4) }),
    createFile: async (name, opts) => {
      assert.equal(opts.overwrite, false)
      if (change === 'late' && name.endsWith('-Paint.psd')) doc.activeHistoryState.id++
      return { name, write: (s) => (report = JSON.parse(s)) }
    },
  }
  const uxp = {
    entrypoints: { setup() {} },
    host: { version },
    storage: {
      formats: {},
      localFileSystem: { getDataFolder: async () => folder, getPluginFolder: async () => folder },
    },
  }
  const document = {
    getElementById: (id) =>
      (nodes[id] ??= {
        style: {},
        addEventListener(type, fn) {
          this[type] = fn
        },
      }),
  }
  const study = spec(
    ...['A', 'B'].map((name) => ({ name, bounds: { left: 0, top: 0, right: 1, bottom: 1 }, size: 4 }))
  )
  if (['groups', 'late'].includes(change)) study.groups = [{ name: 'Group', count: 2 }]
  const run = runInNewContext(source + '\n' + groups + '\n' + player + ';run', {
    photoshopVersions,
    require: (k) => (k === 'uxp' ? uxp : ps),
    document,
    study,
    setTimeout(fn) {
      if (change === 'history') doc.activeHistoryState.id++
      if (change === 'stop') nodes.stop.click()
      fn()
    },
  })
  return { run, commits, files, audit: () => report, stats: () => [writes, saves, report?.status] }
}
for (const [change, expected, commits] of [
  ['extra', [0, 0, 'stopped'], []],
  ['inactive', [0, 0, 'stopped'], []],
  ['replace', [0, 0, 'stopped'], []],
  ['stale', [2, 1, 'saved'], [true, true]],
  ['wide', [0, 0, 'stopped'], []],
  ['deep', [0, 0, 'stopped'], []],
  ['boards', [0, 0, 'stopped'], []],
  ['none', [2, 1, 'saved'], [true, true]],
  ['mid', [1, 0, 'stopped'], [false]],
  ['history', [1, 0, 'stopped'], [true]],
  ['stop', [1, 0, 'stopped'], [true]],
])
  test('offline study requires explicit start, guards each layer and save: ' + change, async () => {
    const h = harness(change)
    assert.deepEqual(h.stats(), [0, 0, undefined])
    await h.run()
    assert.deepEqual(h.stats(), expected)
    assert.deepEqual(h.commits, commits)
  })

test('grouped Live keeps the checked master and activates a separate brush copy', async () => {
  const h = harness('groups', '28.0.0')
  await h.run()
  assert.equal(h.audit().host, '28.0.0')
  assert.deepEqual(h.stats(), [2, 2, 'saved'])
  const { name, handoff } = h.audit()
  assert.equal(handoff.name, '手修 · 在此落笔')
  assert.equal(handoff.file, name + '-Paint.psd')
  assert.deepEqual(h.files, [
    [name + '.psd', ['group', 'bg']],
    [handoff.file, ['pixel', 'group', 'bg']],
  ])
})
test('a history change before handoff keeps the master and cancels the copy', async () => {
  const h = harness('late')
  await h.run()
  assert.deepEqual(h.stats(), [2, 1, 'stopped'])
  assert.equal(h.audit().handoff, undefined)
})
