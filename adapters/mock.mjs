import { ensure } from '../core/contracts.mjs'
import { canvas, intersection, width, height, area } from '../core/pixels.mjs'
const offset = { left: 116, top: 420, right: 180, bottom: 452 }
function document(key) {
  const base = {
    key,
    name: 'Sample.psd',
    version: '1',
    width: 1024,
    height: 1024,
    mode: 'RGB',
    depth: 8,
    profile: 'sRGB IEC61966-2.1',
    channels: ['R', 'G', 'B'],
    activeChannels: ['R', 'G', 'B'],
    selection: null,
  }
  function layer(key, kind, bounds, parent = null) {
    return {
      key,
      kind,
      bounds,
      parent,
      name: kind === 'group' ? 'Group' : 'Sample',
      visible: true,
      selected: key === 'mark',
      opacity: 100,
      locks: { all: key === 'paper', alpha: false, position: false, pixels: false },
    }
  }
  return {
    ...base,
    layers: [
      layer('mark', 'pixel', offset),
      layer('stack', 'group', null),
      layer('empty', 'pixel', null, 'stack'),
      layer('type', 'text', null, 'stack'),
      layer('paper', 'pixel', canvas(base)),
    ],
  }
}

export function mockReader() {
  const docs = [document('a'), document('b')]
  return {
    backend: 'mock',
    projectId: 'example',
    evidence: 'synthetic',
    docs,
    online: true,
    async status() {
      return { available: this.online, version: null }
    },
    async list() {
      ensure(this.online, 'UNAVAILABLE')
      return docs
    },
    async read(doc, layer, bounds) {
      const active = docs.find((d) => d.key === doc.key)
      ensure(active, 'STALE_BINDING')
      const sourceBounds = layer ? layer.bounds && intersection(bounds, layer.bounds) : bounds
      const frame = {
        documentKey: doc.key,
        layerKey: layer?.key ?? null,
        version: active.version,
        sourceBounds,
      }
      if (!sourceBounds) return { ...frame, empty: true }
      const bytes = new Uint8Array(4 * area(sourceBounds))
      const first = doc.key === 'a'
      const color = layer
        ? first
          ? [224, 84, 48, 128]
          : [48, 84, 224, 128]
        : first
          ? [239, 169, 151, 255]
          : [151, 169, 239, 255]
      const paper = [255, 255, 255, 255]
      let i = 0
      for (let y = sourceBounds.top; y < sourceBounds.bottom; y++)
        for (let x = sourceBounds.left; x < sourceBounds.right; x++) {
          const ink =
            x >= offset.left &&
            x < offset.right &&
            y >= offset.top &&
            y < offset.bottom &&
            layer?.key !== 'paper'
          bytes.set(ink ? color : paper, i)
          i += 4
        }
      return {
        ...frame,
        level: 0,
        width: width(sourceBounds),
        height: height(sourceBounds),
        components: 4,
        bytes,
      }
    },
  }
}
