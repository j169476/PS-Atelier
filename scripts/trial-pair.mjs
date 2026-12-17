// Offline reference only. Simulate a second host with its own PSD copy.
import { readPsd } from 'ag-psd'
import { PNG } from 'pngjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { decodeEdition, exportLayers, sha } from '../adapters/edition.mjs'
import { trialReader } from '../adapters/alternate.mjs'
import { createReader } from '../core/reader.mjs'
import { mockReader } from '../adapters/mock.mjs'
import { halfRgba } from '../core/pixels.mjs'

export async function trialPair(bytes, pin) {
  assert.ok(sha(bytes) === pin, 'STALE_REVISION')
  const one = Buffer.from(bytes),
    two = Buffer.from(bytes)
  const { program, png } = decodeEdition(one)
  const reference = PNG.sync.read(png)
  const candidate = readPsd(two, { useImageData: true, skipThumbnail: true })
  const { width, height, layers, paths } = program
  const tree = exportLayers(candidate.children)
  assert.deepEqual(program.tree, tree)
  assert.equal(candidate.width, width)
  assert.equal(candidate.height, height)
  assert.equal(candidate.imageResources.savedPaths?.length ?? 0, paths)
  // Synthetic identifiers and metadata. Only the tree and composite are compared.
  const snapshot = mockReader().docs[0]
  Object.assign(snapshot, { width, height, version: pin, layers: [] })
  function add(rows, parent = null) {
    for (const l of rows) {
      const key = String(snapshot.layers.length + 1)
      snapshot.layers.push({
        key,
        name: l.name,
        visible: !l.hidden,
        kind: l.children ? 'group' : 'other',
        parent,
        bounds: null,
        selected: false,
        opacity: 100,
        locks: { all: true, alpha: true, position: true, pixels: true },
      })
      if (l.children) add(l.children, key)
    }
  }
  add(tree)
  const projectId = randomUUID()
  const peer = {
    catalog: {
      protocol: 1,
      localOnly: true,
      silent: true,
      history: false,
      coordinates: 'document-px',
      encoding: 'rgba8-straight-srgb',
      operations: ['capture'],
    },
    snapshot,
    projectId,
    async call(name, { key, version, layer, box }) {
      assert.equal(name, 'capture')
      assert.equal(layer, null)
      const { left, top, right, bottom } = box
      const rgba = new Uint8Array(4 * (right - left) * (bottom - top))
      for (let y = top; y < bottom; y++)
        rgba.set(
          candidate.imageData.data.subarray(4 * (width * y + left), 4 * (width * y + right)),
          4 * (right - left) * (y - top)
        )
      return { key, version, layer, box, rgba }
    },
  }
  const host = trialReader(peer, { doc: snapshot, projectId })
  const call = createReader({ host, pixels: 'region', encode: (b) => b })
  const {
    data: {
      sessionId,
      documents: [doc],
    },
  } = await call('ps_inspect', {})
  const request = {
    projectId,
    sessionId,
    documentRef: doc.documentRef,
    expectedRevision: doc.observedRevision,
  }
  let tiles = 0,
    pixels = 0
  for (let top = 0; top < height; top += 256)
    for (let left = 0; left < width; left += 256) {
      const w = Math.min(256, width - left),
        h = Math.min(256, height - top)
      const bounds = { left, top, right: left + w, bottom: top + h }
      const r = await call('ps_preview', { ...request, bounds })
      assert.equal(r.data.status, 'ok')
      const patch = { width: w, height: h, data: Buffer.alloc(w * h * 4) }
      PNG.bitblt(reference, patch, left, top, w, h, 0, 0)
      assert.ok(patch.data.equals(r.image), 'PREVIEW_DRIFT')
      if (!tiles && w % 2 === 0 && h % 2 === 0) {
        const half = await call('ps_preview', { ...request, bounds, scale: 0.5 })
        assert.deepEqual(half.image, halfRgba(patch.data, w, h))
      }
      pixels += w * h
      tiles++
    }
  assert.ok(pixels === width * height && sha(one) === pin && sha(two) === pin)
  return { width, height, layers, paths, tiles, pixels }
}
