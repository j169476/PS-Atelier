import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { connectedPhotoshop } from '../adapters/uxp-service.mjs'
import { panelIdentity, panelPin, pluginData, pluginReport } from '../adapters/identity.mjs'
import { hostSource, photoshopVersions } from '../core/drawing/photoshop-host.mjs'

const ready = 'UXP Developer Service now running at port 14001\n'
const connected = (v) => 'PS(' + v + ') connected to service ... \n'
const info = { id: 'test-pair', server: 'a'.repeat(64) }
const panel = 'b'.repeat(64)
async function temp(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ps-atelier-pair-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
test('UXP service only selects one calibrated Photoshop on its own port', () => {
  assert.deepEqual(photoshopVersions, ['25.9.0', '28.0.0'])
  assert.deepEqual([...runInNewContext(hostSource + 'photoshopVersions')], photoshopVersions)
  for (const host of photoshopVersions) {
    assert.equal(connectedPhotoshop(ready + connected(host)), host)
    assert.equal(connectedPhotoshop(connected(host)), null)
    assert.equal(connectedPhotoshop(ready + 'PS(' + host + ') connected to serv'), null)
    assert.equal(connectedPhotoshop(ready.replace('14001', '140010') + connected(host)), null)
    assert.equal(connectedPhotoshop(ready + 'ID(25.9.0) connected to service'), null)
    assert.throws(() => connectedPhotoshop(ready + connected(host) + connected('28.0.0')), /MULTIPLE_HOSTS/)
  }
  for (const v of ['26.0.0', '27.0.0', '28.0.1', '28.0.0-beta', '25.9.00'])
    assert.throws(() => connectedPhotoshop(ready + connected(v)), /UNSUPPORTED_HOST/)
})
test('UXP data folders derive only from the two exact host versions', async (t) => {
  const dir = await temp(t)
  const old = process.env.APPDATA
  process.env.APPDATA = dir
  t.after(() => {
    if (old === undefined) delete process.env.APPDATA
    else process.env.APPDATA = old
  })
  for (const version of photoshopVersions) {
    const path = await pluginData(version, 'local.psatelier.q1234')
    assert.ok(
      path.endsWith(join('PHSP', version.split('.')[0], 'Developer', 'local.psatelier.q1234', 'PluginData'))
    )
  }
  const plugin = 'local.psatelier.live'
  const name = 'Atelier-1234567890123.json'
  const older = await pluginData('25.9.0', plugin)
  const newer = await pluginData('28.0.0', plugin)
  await mkdir(older, { recursive: true })
  await mkdir(newer, { recursive: true })
  await assert.rejects(pluginReport(plugin, name))
  await writeFile(join(newer, name), '{}')
  await assert.rejects(pluginReport(plugin, name))
  await writeFile(join(newer, name), JSON.stringify({ host: '28.0.0' }))
  assert.equal((await pluginReport(plugin, name)).folder, newer)
  await writeFile(join(older, name), '{}')
  await assert.rejects(pluginReport(plugin, name))
  await rm(join(newer, name))
  assert.equal((await pluginReport(plugin, name)).folder, older)
  await assert.rejects(pluginReport(plugin, '../report.json'))
  await assert.rejects(pluginData('../25'))
  await assert.rejects(pluginData('28.0.0', '../other'))
})
test('pin the actual paired host, reject mismatched data and keep existing 2024 pins readable', async (t) => {
  const dir = await temp(t)
  const pin = join(dir, 'panel.pub'),
    identity = join(dir, 'identity.json')
  await writeFile(pin, panel)
  assert.deepEqual(await panelPin(dir), { host: '25.9.0', panel })
  assert.equal(await panelIdentity(info, '28.0.0', dir), null)
  await writeFile(identity, JSON.stringify({ ...info, panel }))
  assert.deepEqual(await panelIdentity(info, '25.9.0', dir), { host: '25.9.0', panel })
  await assert.rejects(panelIdentity(info, '28.0.0', dir))
  for (const host of photoshopVersions) {
    await writeFile(identity, JSON.stringify({ ...info, panel, host }))
    const binding = await panelIdentity(info, host, dir)
    assert.deepEqual(binding, { host, panel })
    await writeFile(pin, JSON.stringify(binding))
    assert.deepEqual(await panelPin(dir), binding)
    assert.equal(await panelIdentity({ ...info, server: 'c'.repeat(64) }, host, dir), null)
    await assert.rejects(panelIdentity(info, host === '25.9.0' ? '28.0.0' : '25.9.0', dir))
  }
  await writeFile(pin, JSON.stringify({ host: '26.0.0', panel }))
  await assert.rejects(panelPin(dir))
})
