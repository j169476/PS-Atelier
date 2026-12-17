// 4K on the long edge, at most 12 Mi pixels. Specialized tools retain
// their own limits. Spooling and reopening still have a 128 MiB file cap.
export const canvasFits = (width, height) =>
  [width, height].every((n) => Number.isInteger(n) && n >= 64 && n <= 4096) &&
  width * height <= 12 * 1024 * 1024
export function stagePlan(stages, length) {
  if (
    !Array.isArray(stages) ||
    stages.length < 1 ||
    stages.length > 6 ||
    !stages.every((k, i) => Number.isInteger(k) && k > 0 && k < length && (!i || k > stages[i - 1]))
  )
    throw Error('INVALID_STAGES')
  return stages
}
