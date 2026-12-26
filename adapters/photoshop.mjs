import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile, unlink, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensure, ReadError } from '../core/contracts.mjs'
import { hostSource, photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { area } from '../core/pixels.mjs'
import { projectStore, readSmall } from './store.mjs'

async function instanceId() {
  const tasklist = join(process.env.SystemRoot, 'System32', 'tasklist.exe')
  const { stdout } = await promisify(execFile)(
    tasklist,
    ['/fo', 'csv', '/nh', '/fi', 'IMAGENAME eq Photoshop.exe'],
    { windowsHide: true, timeout: 5000 }
  )
  const matches = [...stdout.matchAll(/^"Photoshop\.exe","(\d+)"/gim)]
  ensure(matches.length === 1, 'UNAVAILABLE')
  return matches[0][1]
}
async function launch(exe, script) {
  await new Promise((resolve, reject) => {
    const child = spawn(exe, [script], { windowsHide: true, stdio: 'ignore' })
    child.once('error', () => reject(new ReadError('UNAVAILABLE')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
async function receive(work, request) {
  const path = join(work, 'response.json')
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    // Finish collecting a native read even if the client cancelled. This lets us
    // remove the pixel exchange file and avoids overlapping two host reads.
    await delay(100)
    try {
      const result = JSON.parse(await readSmall(path, 256 * 1024))
      ensure(result.id === request.id && photoshopVersions.includes(result.host))
      if (result.error) throw new ReadError(result.error)
      if (result.frame?.sourceBounds) {
        const pixels = join(work, 'pixels.bin')
        result.frame.bytes = await readSmall(pixels, area(request.bounds) * 4)
        await unlink(pixels)
      }
      return result
    } catch (e) {
      if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
    }
  }
  throw new ReadError('UNAVAILABLE')
}
export async function photoshopReader(run, photoshop) {
  ensure(process.platform === 'win32' && isAbsolute(photoshop) && basename(photoshop) === 'Photoshop.exe')
  const exe = await realpath(photoshop)
  ensure(exe === photoshop)
  const store = await projectStore(run)
  const source = (
    await Promise.all(
      ['photoshop', 'read'].map((file) =>
        readFile(new URL('../apps/uxp/' + file + '.js', import.meta.url), 'utf8')
      )
    )
  ).join('\n')
  async function invoke(args, signal) {
    const instance = await instanceId()
    const { target, work } = await store.request()
    const script = join(work, 'read.psjs')
    const request = {
      id: randomUUID(),
      instance,
      dir: 'file:' + work.replaceAll('\\', '/'),
      target: target.replaceAll('\\', '/'),
      ...args,
    }
    await writeFile(script, hostSource + '\nconst request=' + JSON.stringify(request) + ';\n' + source, {
      flag: 'wx',
    })
    ensure(!signal?.aborted, 'CANCELLED')
    await launch(exe, script)
    const result = await receive(work, request)
    ensure((await instanceId()) === instance, 'STALE_BINDING')
    return result
  }
  return {
    projectId: store.projectId,
    backend: 'photoshop',
    evidence: 'A0-manual / Photoshop / single-shot',
    async status(signal) {
      try {
        const { host } = await invoke({}, signal)
        return { available: true, version: host }
      } catch (e) {
        if (e.code !== 'UNAVAILABLE') throw e
        return { available: false, version: null }
      }
    },
    async list(signal) {
      return (await invoke({}, signal)).docs
    },
    async read({ key, version }, layer, bounds, signal) {
      return (await invoke({ key, version, layer: layer?.key ?? null, bounds }, signal)).frame
    },
  }
}
