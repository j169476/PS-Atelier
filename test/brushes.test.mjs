import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdtemp, realpath, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { loadSet, mount, tag, parseSet } from '../adapters/brush-library.mjs'
import { brushProtocol } from '../adapters/brushes.mjs'
import {
  controls,
  sheet,
  sample,
  approximate,
  testCurve,
  classify,
  author,
} from '../adapters/brush-sheet.mjs'
import { compose } from '../core/studio.mjs'
import { route } from '../core/skill-router.mjs'

const rev = 'e'.repeat(64)
const row = {
  name: 'Fine',
  group: 'Pens',
  thumb: false,
  shape: false,
  grain: false,
  bundled: 'Brush-Preset-Hard.png',
  dynamicsPressureSize: 1,
}
const lib = { revision: rev, items: [row], selected: async () => [row] }
const local = (opts = {}) => brushProtocol({ slot: 'test', load: async () => lib, ...opts })
const source = 'external',
  ps = 'photoshop',
  preview = { source, indices: [0], assetRevision: rev }
function archive(extra = '') {
  return execFileSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-I',
      '-B',
      '-c',
      `
import sys,io,zipfile,plistlib as p
b=io.BytesIO()
with zipfile.ZipFile(b,'w') as z:
 z.writestr('brushset.plist',p.dumps({'name':'Group','brushes':['a','b']}))
 for key in ['a','b']:
  z.writestr(key+'/Brush.archive',p.dumps({'$objects':['$null',{'name':p.UID(2),'bundledShapePath':'Brush-Preset-Hard.png'},'Test '+key]},fmt=p.FMT_BINARY))
 if sys.argv[1]: z.writestr(sys.argv[1],b'x')
sys.stdout.buffer.write(b.getvalue())
`,
      extra,
    ],
    { windowsHide: true }
  )
}
test('mounts are replaceable pointers, tags follow content and stale or malformed mounts cannot replace a good one', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'atelier-shelf-')))
  const path = join(base, 'set.brushset'),
    bad = join(base, 'bad.brushset')
  await writeFile(path, archive())
  await writeFile(bad, archive('../escape'))
  await assert.rejects(mount('../x', path, base))
  await assert.rejects(mount('a', 'relative.brushset', base), /INVALID_SOURCE/)
  const id = 'a'
  assert.deepEqual(await mount(id, path, base), { slot: id, group: 'Group', count: 2 })
  const first = await loadSet(id, base)
  await assert.rejects(mount(id, bad, base), /INVALID_BRUSHSET/)
  assert.equal((await loadSet(id, base)).revision, first.revision)
  await tag(id, first.revision, 1, 'fringe', base)
  await assert.rejects(tag(id, first.revision, 0, 'red', base), /STALE_ASSET/)
  const second = await loadSet(id, base)
  const api = local({ load: async () => second })
  const hit = (await api.call('ps_brush_search', { source, keyword: 'FRINGE' })).data
  assert.equal(hit.total, 1)
  assert.equal(hit.rows[0].index, 1)
  const p = await api.call('ps_brush_preview', { source, indices: [1, 0], assetRevision: second.revision })
  assert.deepEqual(
    p.data.rows.map((r) => [r.index, r.name, r.group, r.usage]),
    [
      [1, 'Test b', 'Group', 'fringe'],
      [0, 'Test a', 'Group', undefined],
    ]
  )
  assert.ok(!JSON.stringify(p.data).includes(path))
  assert.ok((await readFile(join(base, 'brushes-a.local'))).length < 1024)
  await mount(id, path, base)
  const third = await loadSet(id, base)
  assert.notEqual(first.revision, third.revision)
  assert.equal(third.items[1].usage, undefined)
  await assert.rejects(parseSet(Buffer.from('bad')), /INVALID_BRUSHSET/)
})
test('native catalogue is bounded, nested, case folded and defaults to MCP', async () => {
  const items = Array.from({ length: 2001 }, (_, i) => ({
    name: 'B' + i,
    group: i === 2000 ? 'Elsewhere' : i ? 'MCP/Hair' : 'MCP',
    unique: true,
  }))
  const api = brushProtocol({ native: true, batch: async () => ({ items, revision: rev, ready: true }) })
  const search = async (args) => (await api.call('ps_brush_search', { source: ps, ...args })).data
  const page = await search({})
  assert.deepEqual([page.total, page.rows.length, page.next], [2000, 6, 6])
  assert.ok(JSON.stringify(page).length < 1200)
  assert.equal((await search({ offset: 1999, limit: 12 })).rows.length, 1)
  assert.equal((await search({ keyword: 'ｂ2000' })).total, 1)
  const g = (await api.call('ps_brush_groups', { source: ps, limit: 1 })).data
  assert.equal(g.total, 3)
  assert.equal((await search({ groupKey: g.rows[0].groupKey })).total, 1)
  assert.equal((await search({ group: 'MCP/Hair' })).total, 1999)
  assert.equal((await search({ group: 'mc' })).total, 0)
  for (const bad of [{ limit: 13 }, { offset: -1 }, { limit: 0 }, { path: 'any' }, { keyword: '  ' }])
    assert.equal((await search(bad)).code, 'INVALID_ARGUMENT')
  assert.equal((await search({ assetRevision: 'f'.repeat(64) })).code, 'STALE_ASSET')
})
test('discovery and previews reject invalid controls, replays and arbitrary inputs', async () => {
  const api = local()
  assert.ok(!api.tools.some((t) => t.name === 'ps_brush_plan'))
  for (const [input, code] of [
    [{ author: true, pressure: false }, 'STATIC_PREVIEW'],
    [{ author: true }, 'NO_THUMBNAIL'],
    [{ source: ps }, 'SOURCE_DISABLED'],
    [{ indices: [0, 0] }, 'DUPLICATE_INDEX'],
    [{ indices: [9] }, 'INVALID_INDEX'],
    [{ indices: Array(9).fill(0) }, 'INVALID_ARGUMENT'],
    [{ overrides: { size: 49 } }, 'INVALID_ARGUMENT'],
    [{ assetRevision: '2'.repeat(64) }, 'STALE_ASSET'],
  ]) {
    assert.equal((await api.call('ps_brush_preview', { ...preview, ...input })).data.code, code)
  }
  assert.equal((await api.call('ps_brush_preview', preview, AbortSignal.abort())).data.code, 'CANCELLED')
})
test('numbered previews decode, settings affect pixels and unsupported hardness is explicit', () => {
  const a = sample(approximate(row).brush)
  const b = sample(
    approximate(row, { hardness: 0, opacity: 57, flow: 26, angle: -32, size: 17 }, false).brush
  )
  assert.notDeepEqual(a, b)
  assert.equal(classify(a), 'line')
  assert.equal(classify(Buffer.alloc(a.length, 255)), 'empty')
  const out = sheet([a, b, b, a, a, b, a, b])
  const decoded = PNG.sync.read(out)
  assert.deepEqual([decoded.width, decoded.height], [600, 416])
  assert.equal(author({ thumbData: out.toString('base64') }).length, 256 * 96 * 3)
  assert.throws(() => author({ thumbData: 'x' }), /INVALID_BITMAP/)
  for (const bad of [
    { size: 0 },
    { flow: 101 },
    { angle: -181 },
    { hardness: -1 },
    { opacity: 1.2 },
    { action: 'set' },
  ])
    assert.ok(!controls.safeParse(bad).success)
  assert.throws(() => approximate({ ...row, shape: true }, { hardness: 15 }), /UNSUPPORTED_HARDNESS/)
  assert.throws(() => approximate({ ...row, grain: true }), /MISSING_GRAIN/)
  assert.throws(() => approximate({ ...row, bundled: 'custom' }, { hardness: 0 }), /UNSUPPORTED_HARDNESS/)
})
test('paper grain remains in document space across clipped tiles', () => {
  const brush = approximate(row, {}, false).brush
  brush.tip.paper = [
    [255, 0],
    [0, 255],
  ]
  const paint = (clip) =>
    compose({ width: 256, height: 96 }, [
      { ...brush, type: 'ink', knots: testCurve, ...(clip ? { clip } : {}) },
    ])
  const a = paint(),
    b = paint({ left: 101, top: 19, right: 155, bottom: 84 })
  const alpha = ({ data, box }, x, y) => data[4 * ((y - box.top) * (box.right - box.left) + x - box.left) + 3]
  let n = 0
  for (let y = b.box.top; y < b.box.bottom; y++)
    for (let x = b.box.left; x < b.box.right; x++) {
      const v = alpha(b, x, y)
      assert.equal(v, alpha(a, x, y))
      if (v) {
        n++
        assert.equal((x + y) % 2, 0)
      }
    }
  assert.ok(n > 100)
})
test('native failure blocks uncertain retries and never returns host errors verbatim', async () => {
  const api = brushProtocol({
    native: true,
    batch: async () => {
      throw Error('BRUSH_RESTORE')
    },
  })
  assert.equal((await api.call('ps_brush_preview', { ...preview, source: ps })).data.code, 'BRUSH_RESTORE')
  assert.equal((await api.call('ps_brush_groups', { source: ps })).data.code, 'CHECK_HOST')
  assert.ok((await api.call('ps_capabilities', {})).data.nativeBlocked)
  const failed = local({
    load: async () => {
      throw Error('bad file user secret')
    },
  })
  assert.equal((await failed.call('ps_brush_search', { source })).data.code, 'BRUSH_UNAVAILABLE')
})
test('Studio planning delegates only a new layer, rechecks the selected pack before committing', async () => {
  let version = rev,
    guard
  const project = {
    tools: [],
    call: async (name, args, signal, verify) => {
      assert.equal(name, 'ps_plan')
      assert.equal(args.edit.kind, 'paint')
      assert.equal(args.edit.layers.length, 1)
      const stroke = args.edit.layers[0].steps[0]
      assert.equal(stroke.type, 'ink')
      assert.equal(stroke.ink.id, 'test')
      assert.ok(!('clip' in stroke))
      guard = verify
      return { data: { status: 'ok' } }
    },
  }
  const api = local({ project, load: async () => ({ ...lib, revision: version }) })
  const args = {
    projectId: randomUUID(),
    requestId: randomUUID(),
    sessionId: randomUUID(),
    revision: rev,
    assetRevision: rev,
    index: 0,
    name: 'Retouch',
    stroke: 'test',
    color: [21, 24, 27],
    knots: testCurve,
  }
  assert.ok((await api.call('ps_brush_plan', args)).data.brush.approximate)
  await guard()
  version = '1'.repeat(64)
  await assert.rejects(guard(), /STALE_ASSET/)
  assert.equal((await api.call('ps_brush_plan', args)).data.code, 'STALE_ASSET')
  assert.deepEqual(
    route({ photoshop: true, scope: 'line', technique: 'example-tool' }).selected.map((r) => r.level),
    [0, 1]
  )
})

test('offline review keeps user-controlled brush labels inside JSON', async () => {
  const { reviewPage } = await import('../scripts/brush-review.mjs')
  const title = '</script><script>alert(1)</script>'
  const entries = { Studio: [{ name: title }] }
  const html = await reviewPage(entries)
  assert.ok(!html.includes(title))
  assert.deepEqual(JSON.parse(html.match(/id="data">([\s\S]*?)<\/script>/)[1]), entries)
})

test('concurrent requests do not disturb an unfinished native call or its recovery', async () => {
  const { promise, resolve } = Promise.withResolvers()
  const api = brushProtocol({ native: true, batch: () => promise })
  const first = api.call('ps_brush_groups', { source: ps })
  assert.equal((await api.call('ps_brush_groups', { source: ps })).data.code, 'BUSY')
  resolve({ items: [{ name: 'A', group: 'G' }], ready: true, revision: rev })
  assert.equal((await first).data.total, 1)
  assert.equal((await api.call('ps_capabilities', {})).data.nativeBlocked, false)
})
