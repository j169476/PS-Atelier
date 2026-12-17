// An explicit lookup. No path, script or module name is derived from the request.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { route, grade } from '../core/skill-router.mjs'

const styles = []
const packs = []
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
const brief = z.strictObject({
  id: key,
  version: z.int().positive(),
  scope: key,
  renderer: key.optional(),
  photoshop: z.boolean(),
  technique: key.optional(),
})

export function lookup(styles, packs, techniques = []) {
  function catalog() {
    return styles.map(({ id, version, scope, skills, evidence }) => ({
      id,
      version,
      scope,
      skills: [...skills],
      grade: grade(evidence),
    }))
  }

  function selectStyle(input) {
    const { id, version, technique, ...context } = brief.parse(input)
    const candidate = styles.find((s) => s.id === id && s.version === version && s.scope === context.scope)
    const choices = packs.filter((p) => p.preset.style === id && p.preset.version === version)
    const pack = choices.find((p) => p.preset.renderer === context.renderer)
    const result = route({
      ...context,
      technique: techniques.includes(technique) ? technique : undefined,
      request: { id, version },
      candidate,
      preset: (pack ?? choices[0])?.preset,
    })
    if (result.selected.some((s) => s.level === 3)) result.settings = structuredClone(pack.settings)
    return structuredClone(result)
  }

  return { catalog, selectStyle }
}
export const { catalog, selectStyle } = lookup(styles, packs)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (!args.length) console.log(JSON.stringify(catalog(), null, 2))
  else {
    if (args.length < 3 || args.length > 5 || !/^[1-9][0-9]*$/.test(args[1]))
      throw Error('Expected id version scope [renderer [technique]]')
    const [id, v, scope, renderer, technique] = args
    console.log(
      JSON.stringify(
        selectStyle({ id, version: Number(v), scope, renderer, technique, photoshop: true }),
        null,
        2
      )
    )
  }
}
