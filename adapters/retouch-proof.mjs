// Shared by the local retouch host and the UXP build. Separate key and
// random nonces for receipts at rest. The payload contains only ASCII IDs.
export function proofCodec(nacl, secret, peer, id) {
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))
  const prefix = ascii('Atelier checkpoint v1/' + id + '/')
  const mix = new Uint8Array(prefix.length + 32)
  mix.set(prefix)
  mix.set(nacl.box.before(peer, secret), prefix.length)
  const key = nacl.hash(mix).slice(0, 32)
  return {
    seal(proof) {
      const nonce = nacl.randomBytes(24)
      const data = nacl.secretbox(ascii(JSON.stringify(proof)), nonce, key)
      const out = new Uint8Array(24 + data.length)
      out.set(nonce)
      out.set(data, 24)
      return out
    },
    open(bytes) {
      if (bytes.length < 41 || bytes.length > 4096) throw Error('Invalid receipt')
      const plain = nacl.secretbox.open(bytes.subarray(24), bytes.subarray(0, 24), key)
      if (!plain) throw Error('Invalid receipt')
      return JSON.parse(String.fromCharCode.apply(null, plain))
    },
  }
}
