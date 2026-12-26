// Only the paired paint build includes this module. A new job exclusively
// reserves its file before the first mutation. An empty file proves nothing.
function jobStorage(config, folder, secret) {
  const { version } = require('uxp').host
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))
  const digest = (bytes) => hex(nacl.hash(bytes))
  const key = nacl.hash(ascii('PS Atelier receipt v1/' + config.id + '/' + hex(secret))).slice(0, 32)
  function check(ok) {
    if (!ok) throw Error('UNKNOWN')
  }
  function filename(args) {
    check(
      typeof args.requestId === 'string' &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(args.requestId)
    )
    check(typeof args.ticket === 'string' && /^[0-9a-f]{64}$/.test(args.ticket))
    check(String(folder.nativePath).replace(/\\/g, '/') === config.data)
    return 'receipt-' + config.id + '-' + args.requestId + '.bin'
  }
  function open(raw, args) {
    check(
      typeof raw === 'string' &&
        raw.length > 80 &&
        raw.length < 8192 &&
        /^[0-9a-f]+$/.test(raw) &&
        !(raw.length % 2)
    )
    const bytes = unhex(raw)
    const plain = nacl.secretbox.open(bytes.subarray(24), bytes.subarray(0, 24), key)
    check(plain)
    const saved = JSON.parse(String.fromCharCode.apply(null, plain))
    check(
      saved.pair === config.id &&
        saved.requestId === args.requestId &&
        saved.ticket === args.ticket &&
        saved.workKey === args.workKey &&
        saved.host === version
    )
    return saved
  }
  return {
    async reserve(args) {
      const file = await folder.createFile(filename(args), { overwrite: false })
      // UXP can defer creation until the first write. Verify the reservation
      // before entering Photoshop, separately from the authenticated outcome.
      const mark = async (stage) => {
        await file.write(stage)
        check((await file.read()) === stage)
      }
      await mark('reserved')
      return {
        start: () => mark('started'),
        finish: async (body) => {
          const record = {
            ...body,
            pair: config.id,
            requestId: args.requestId,
            workKey: args.workKey,
            ticket: args.ticket,
            host: version,
          }
          const nonce = nacl.randomBytes(24)
          const raw = hex(nonce) + hex(nacl.secretbox(ascii(JSON.stringify(record)), nonce, key))
          await file.write(raw)
          const read = await file.read()
          check(raw === read)
          open(read, args)
        },
      }
    },
    async load(args) {
      const name = filename(args)
      const file = await folder.getEntry(name)
      check(file.isFile && file.name === name)
      return open(await file.read(), args)
    },
    async fingerprint(request, owned, docs) {
      const stable = docs.map((d) => {
        check(d.key.startsWith(request.instance + ':'))
        return { ...d, key: d.key.slice(request.instance.length + 1) }
      })
      const json = JSON.stringify(stable).replace(
        /[^\x20-\x7e]/g,
        (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
      )
      const bounds = { left: 0, top: 0, right: 1024, bottom: 1024 }
      let pixels
      const frame = await readPhotoshop(
        {
          ...request,
          target: owned.target,
          owned,
          key: request.instance + ':' + owned.id,
          version: owned.version,
          bounds,
          layer: null,
        },
        async (bytes) => {
          pixels = digest(new Uint8Array(bytes))
        }
      )
      check(!frame.error && pixels && frame.frame?.width === 1024 && frame.frame.height === 1024)
      return digest(ascii(json + '/' + pixels))
    },
  }
}
