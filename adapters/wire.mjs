// This function is also bundled verbatim for UXP, where TextEncoder is absent.
// All control messages are authenticated. The encrypted reply can carry one RGBA plane.
export function makeWire(nacl, secret, peer, role) {
  const requireValid = (value) => {
    if (!value) throw Error('Invalid panel message')
  }
  requireValid(role === 'server' || role === 'panel')
  requireValid(nacl.scalarMult(secret, peer).some((b) => b !== 0))
  const shared = nacl.box.before(peer, secret)
  let sent = 0,
    received = 0
  function seal(data, payload) {
    const json = JSON.stringify([role, sent++, data]).replace(
      /[^\x20-\x7e]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
    )
    const n = json.length
    requireValid(n <= 262144 && (!payload || payload.length <= 4194304))
    const bytes = new Uint8Array(4 + n + (payload ? payload.length : 0))
    new DataView(bytes.buffer).setUint32(0, n)
    for (let i = 0; i < n; i++) bytes[i + 4] = json.charCodeAt(i)
    if (payload) bytes.set(payload, 4 + n)
    const nonce = nacl.randomBytes(24)
    const sealed = nacl.box.after(bytes, nonce, shared)
    const frame = new Uint8Array(24 + sealed.length)
    frame.set(nonce)
    frame.set(sealed, 24)
    return frame
  }
  function open(frame) {
    requireValid(frame.length >= 45 && frame.length <= 4456492)
    const plain = nacl.box.open.after(frame.subarray(24), frame.subarray(0, 24), shared)
    requireValid(plain && plain.length >= 5)
    const n = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(0)
    requireValid(n <= 262144 && n + 4 <= plain.length)
    let text = ''
    for (let i = 4; i < 4 + n; i += 4096)
      text += String.fromCharCode.apply(null, plain.subarray(i, Math.min(i + 4096, n + 4)))
    const parsed = JSON.parse(text)
    requireValid(
      Array.isArray(parsed) &&
        parsed.length === 3 &&
        parsed[0] === (role === 'panel' ? 'server' : 'panel') &&
        parsed[1] === received
    )
    received++
    return { data: parsed[2], bytes: plain.subarray(n + 4) }
  }
  return { seal, open }
}
