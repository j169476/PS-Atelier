import { join } from 'node:path'
import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { z } from 'zod'
import { ensure, ReadError } from '../core/contracts.mjs'
import { readSmall, local } from './store.mjs'
import { sha, seal, maxBytes, profileName, profileHash, decodeEdition } from './edition.mjs'

const input = z.strictObject({
  projectId: z.string().max(64),
  sessionId: z.uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  exportId: z.uuid().lowercase(),
  format: z.enum(['psd', 'png']),
  action: z.enum(['create', 'verify']),
})
const tools = [
  ['ps_capabilities', 'Get the fixed saved revision and available formats.', z.strictObject({})],
  [
    'ps_export',
    'Publish a new layered PSD or composite PNG. Verify an existing export by the same exportId after interruption. No path input.',
    input,
  ],
].map(([name, description, schema]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(schema, { target: 'draft-7' }),
}))
const save = (path, bytes) => writeFile(path, bytes, { flag: 'wx', flush: true })

export function exportProtocol(options, bridge) {
  const { id: projectId, dir, data, store, secret } = options
  const { program: p } = store
  const revision = p.source
  let busy = false
  async function call(name, args, signal) {
    const ok = (result) => ({
      data: { status: 'ok', backend: 'export', projectId, sessionId: bridge.sessionId, ...result },
    })
    const error = (code) => ({
      data: {
        status: 'error',
        backend: 'export',
        code,
        message:
          {
            STALE_BINDING: 'Read ps_capabilities again and check the export pairing.',
            STALE_REVISION: 'Check the pinned revision before publishing.',
            CHECKPOINT_INVALID: 'The file or completion record is missing or invalid. Do not publish it.',
            UNVERIFIED: 'Photoshop reopen verification failed. Inspect the proof before retrying.',
          }[code] ?? new ReadError(code).message,
      },
    })
    if (name === 'ps_capabilities') {
      if (!z.strictObject({}).safeParse(args).success) return error('INVALID_ARGUMENT')
      const { available, version, transport } = await bridge.status()
      return ok({
        available,
        hostVersion: version,
        transport,
        revision,
        source: p.kind,
        formats: ['psd', 'png'],
        pixels: 'none',
        writeEnabled: false,
        exportEnabled: available,
        width: p.width,
        height: p.height,
        layers: p.layers,
        groups: p.groups,
        paths: p.paths,
        excluded: p.excluded,
      })
    }
    if (name !== 'ps_export') return error('UNSUPPORTED_TOOL')
    const parsed = input.safeParse(args)
    if (!parsed.success) return error('INVALID_ARGUMENT')
    if (busy) return error('BUSY')
    busy = true
    try {
      const a = parsed.data
      const guard = () => {
        ensure(projectId === a.projectId && a.sessionId === bridge.sessionId, 'STALE_BINDING')
        ensure(a.revision === revision, 'STALE_REVISION')
        ensure(!signal?.aborted, 'CANCELLED')
      }
      guard()
      const { exportId, format } = a
      const folder = join(dir, 'export-' + exportId)
      const marker = join(folder, 'complete.json')
      const digest = format === 'psd' ? revision : p.png
      const filename = (format === 'psd' ? 'Master-' : 'Print-') + revision.slice(0, 12) + '.' + format
      const path = join(folder, filename)
      const source = await store.readBaseline()
      guard()
      const tag = (body) => seal(secret, 'complete', { projectId, body })
      const verify = async (replayed) => {
        await local(dir)
        await local(folder)
        const { body, signature } = JSON.parse(await readSmall(marker, 16384))
        ensure(
          signature === tag(body) && body.exportId === exportId && body.revision === revision,
          'CHECKPOINT_INVALID'
        )
        ensure(body.format === format, 'REQUEST_CONFLICT')
        ensure(
          body.sha256 === digest && sha(await readSmall(path, maxBytes)) === digest,
          'CHECKPOINT_INVALID'
        )
        guard()
        return ok({ ...body, path, verified: true, replayed })
      }
      if (a.action === 'verify') return await verify(false)
      ensure((await bridge.status()).available, 'UNAVAILABLE')
      const bytes = format === 'psd' ? source : decodeEdition(source).png
      ensure(sha(bytes) === digest, 'CHECKPOINT_INVALID')
      await local(dir)
      await local(data)
      guard()
      try {
        await mkdir(folder)
      } catch (e) {
        if (e.code === 'EEXIST') return await verify(true)
        throw e
      }
      await local(folder)
      const stage = join(data, 'Proof-' + exportId + '.' + format)
      const checked = async (file) =>
        ensure(sha(await readSmall(file, maxBytes)) === digest, 'CHECKPOINT_INVALID')
      await save(stage, bytes)
      await checked(stage)
      guard()
      const proof = await bridge.edition({ op: 'edition', format, exportId }, signal, a.sessionId)
      ensure(
        proof.format === format && proof.reopened === true && proof.composite === p.composite,
        'UNVERIFIED'
      )
      // Only release the exclusive scratch file after the host has closed
      // its own proof tab. Leave uncertain outcomes untouched for recovery.
      await local(data)
      await checked(stage)
      await unlink(stage)
      await store.readBaseline()
      guard()
      await local(folder)
      await save(path, bytes)
      await checked(path)
      const body = {
        exportId,
        revision,
        format,
        sha256: digest,
        size: bytes.length,
        width: p.width,
        height: p.height,
        profile: profileName,
        iccSha256: profileHash,
        depth: 8,
        reopened: true,
        composite: p.composite,
        excluded: format === 'png' ? p.excluded : [],
        groups: format === 'png' ? 0 : p.groups,
        layers: format === 'png' ? 1 : p.layers,
        paths: format === 'png' ? 0 : p.paths,
      }
      guard()
      await save(marker, JSON.stringify({ body, signature: tag(body) }))
      return await verify(false)
    } catch (e) {
      return error(e instanceof ReadError ? e.code : 'CHECKPOINT_INVALID')
    } finally {
      busy = false
    }
  }
  return { tools, call }
}
