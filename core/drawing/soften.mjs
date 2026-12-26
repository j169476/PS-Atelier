import { photoshopVersions } from './photoshop-host.mjs'
// The lab descriptor also runs inside UXP.
export function softenCommand(request, current) {
  if (
    !request ||
    Object.keys(request).sort().join(',') !== 'layer,radius' ||
    !Number.isSafeInteger(request.layer) ||
    request.layer <= 0 ||
    !Number.isInteger(request.radius * 2) ||
    typeof request.radius !== 'number' ||
    request.radius < 0.5 ||
    request.radius > 6
  )
    throw Error('INVALID_ARGUMENT')
  if (!photoshopVersions.includes(current.host)) throw Error('UNSUPPORTED_HOST')
  if (current.active !== request.layer || current.count !== 1) throw Error('STALE_BINDING')
  if (current.safe !== true || current.selection !== false) throw Error('PROTECTED')
  return {
    _obj: 'gaussianBlur',
    radius: { _unit: 'pixelsUnit', _value: request.radius },
    _options: { dialogOptions: 'silent' },
  }
}
