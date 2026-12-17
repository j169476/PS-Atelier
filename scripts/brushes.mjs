import { resolve } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { mount, tag } from '../adapters/brush-library.mjs'
import { brushProtocol } from '../adapters/brushes.mjs'
const [op, id, ...args] = process.argv.slice(2)
try {
  let result
  if (op === 'mount' && args.length === 1) result = await mount(id, resolve(args[0]))
  else if (op === 'tag' && args.length === 3) {
    await tag(id, args[0], Number(args[1]), args[2])
    result = { tagged: true }
  } else {
    const native = id === '@ps',
      source = native ? 'photoshop' : 'external'
    const api = brushProtocol({ native, slot: native ? undefined : id })
    const [input = '{}', file] = args
    if (
      !['search', 'groups', 'preview'].includes(op) ||
      args.length > 2 ||
      (op === 'preview' && (!file || !file.endsWith('.png')))
    )
      throw Error('INVALID_COMMAND')
    const response = await api.call('ps_brush_' + op, { ...JSON.parse(input), source })
    result = response.data
    if (result.status === 'error') throw Error(result.code)
    if (response.image) await writeFile(file, response.image, { flag: 'wx' })
  }
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(
    /^[A-Z_]+$/.test(error.message) ? error.message : 'Check brush command, local file and shelf.'
  )
  process.exitCode = 1
}
