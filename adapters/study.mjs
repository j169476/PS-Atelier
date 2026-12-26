// Opt-in, read-only comparisons for two locally audited material probes.
// Only the process launcher can select them. No file selector in MCP.
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readPsd, initializeCanvas } from 'ag-psd'
import { ensure, ReadError, workKey } from '../core/contracts.mjs'
import { photoshopVersions } from '../core/drawing/photoshop-host.mjs'
import { runtime } from './identity.mjs'
import { local, readSmall } from './store.mjs'
import { verificationFrame } from './verification.mjs'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function pin(id, root) {
  ensure(id.startsWith('t21-') && workKey.safeParse(id.slice(4)).success, 'INVALID_ARGUMENT')
  const dir = join(root, id)
  await local(dir)
  const load = async (name) => JSON.parse(await readSmall(join(dir, name + '.json'), 65536))
  const { width, height, psdSha256, layerCount } = await load('audit')
  const report = await load('report')
  ensure(
    report.status === 'passed' &&
      report.reopened === true &&
      report.originalUnchanged === true &&
      photoshopVersions.includes(report.host)
  )
  ensure(
    [256, 1536].includes(width) &&
      height === width &&
      Number.isInteger(layerCount) &&
      layerCount >= 4 &&
      layerCount <= 21
  )
  ensure(typeof psdSha256 === 'string' && /^[a-f0-9]{64}$/.test(psdSha256))
  async function frame() {
    await local(root)
    await local(dir)
    const bytes = await readSmall(join(dir, 'study.psd'), 160 * 1024 * 1024)
    ensure(sha(bytes) === psdSha256)
    const meta = readPsd(bytes, {
      skipLayerImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    })
    ensure(
      meta.width === width &&
        meta.height === height &&
        meta.bitsPerChannel === 8 &&
        meta.colorMode === 3 &&
        meta.children?.length === layerCount
    )
    ensure(!meta.linkedFiles?.length && !meta.artboards)
    for (const layer of meta.children) {
      ensure(
        !layer.children &&
          !layer.effects &&
          !layer.adjustment &&
          !layer.vectorMask &&
          !layer.realMask &&
          !layer.placedLayer &&
          !layer.text
      )
      for (const r of [layer, layer.mask].filter(Boolean))
        ensure(
          r.left >= 0 &&
            r.top >= 0 &&
            r.right <= width &&
            r.bottom <= height &&
            r.right > r.left &&
            r.bottom > r.top
        )
    }
    initializeCanvas(
      () => {
        throw Error('Unexpected canvas')
      },
      (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
    )
    return verificationFrame(readPsd(bytes, { useImageData: true, skipThumbnail: true }))
  }
  return { width, height, id: id.slice(4), psdSha256, frame }
}
export async function studyReader(first, last, root = runtime) {
  await local(root)
  ensure(first !== last)
  const a = await pin(first, root),
    b = await pin(last, root)
  ensure(a.width === b.width)
  const study = { workKey: randomUUID(), before: a.id, after: b.id, width: a.width, height: a.height }
  return {
    study,
    backend: 'study',
    projectId: 'study-' + sha(a.psdSha256 + b.psdSha256).slice(0, 32),
    evidence: 'local-psd-pair',
    status: async () => ({ available: true, version: 'PSD-RGB8' }),
    async comparison(args, signal) {
      ensure(
        ['workKey', 'before', 'after'].every((k) => args[k] === study[k]),
        'STALE_BINDING'
      )
      try {
        const before = await a.frame()
        ensure(!signal?.aborted, 'CANCELLED')
        return { before, after: await b.frame() }
      } catch {
        throw new ReadError(signal?.aborted ? 'CANCELLED' : 'CHECKPOINT_INVALID')
      }
    },
  }
}
