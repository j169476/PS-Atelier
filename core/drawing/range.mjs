// Calibration for Photoshop 25.9. The document range is closed at 32768.
// Downconversion breaks ties upward. Expanding is not a lossless inverse.
export function toNative16(value) {
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw Error('INVALID_FULL_RANGE')
  return Math.round((value * 32768) / 65535)
}
export function toFull16(value) {
  if (!Number.isInteger(value) || value < 0 || value > 32768) throw Error('INVALID_NATIVE_RANGE')
  return Math.round((value * 65535) / 32768)
}

// Relative D50 colourants from the two pinned ICC profiles in the QA
// fixtures. Limit this independent soft proof to that pair. Not a CMM.
export function previewRGB(r, g, b, wide) {
  if (![r, g, b].every((x) => Number.isFinite(x) && x >= 0 && x <= 1)) throw Error('INVALID_COMPONENT')
  if (!wide) return [r, g, b].map((x) => Math.round(255 * x))
  const [x, y, z] = [r, g, b].map((c) => c ** (563 / 256))
  const encode = (v) =>
    Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)))
  return [
    encode(1.39825529 * x - 0.398460179 * y + 0.0000062554 * z),
    encode(0.00002094039 * x + 1.00007558 * y + 0.00003050488 * z),
    encode(0.00001405916 * x - 0.042951456 * y + 1.04266758 * z),
  ]
}

// Map half-open integer crops, explicitly excluding the auto-sized canvas
// margins and other artboards. This probe supports nonnegative origins.
export function boardCrop(board, crop, inverse = false) {
  const valid = (b) =>
    b &&
    [b.left, b.top, b.right, b.bottom].every((x) => Number.isSafeInteger(x) && x >= 0) &&
    b.left < b.right &&
    b.top < b.bottom
  if (!valid(board) || !valid(crop)) throw Error('INVALID_CROP')
  const shift = (s) => ({
    left: crop.left + s * board.left,
    top: crop.top + s * board.top,
    right: crop.right + s * board.left,
    bottom: crop.bottom + s * board.top,
  })
  const local = inverse ? shift(-1) : crop
  if (!valid(local) || local.right > board.right - board.left || local.bottom > board.bottom - board.top)
    throw Error('OUTSIDE_BOARD')
  return inverse ? local : shift(1)
}
