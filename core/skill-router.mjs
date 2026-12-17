// Pure selection over explicit inputs. No catalogue, path reads or execution.
import { z } from 'zod'
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
const evidence = z
  .strictObject({
    repeats: z.int().nonnegative().default(0),
    subjects: z.int().nonnegative().default(0),
    limitsRecorded: z.boolean().default(false),
    contradicted: z.boolean().default(false),
  })
  .default({ repeats: 0, subjects: 0, limitsRecorded: false, contradicted: false })
export function grade(input) {
  const e = evidence.parse(input)
  if (!e.repeats || e.contradicted) return 'trial'
  return e.subjects > 1 && e.limitsRecorded ? 'transferable' : 'reproduced'
}
const style = z.strictObject({
  id: key,
  version: z.int().positive(),
  scope: key,
  skills: z.array(key).max(3),
  evidence,
})
const preset = z.strictObject({ id: key, style: key, version: z.int().positive(), renderer: key })
const brief = z.strictObject({
  photoshop: z.boolean(),
  scope: key,
  technique: key.optional(),
  request: z.strictObject({ id: key, version: z.int().positive() }).optional(),
  candidate: style.optional(),
  renderer: key.optional(),
  preset: preset.optional(),
})
export function route(input) {
  const { photoshop, scope, technique, request, candidate: s, preset: p, renderer } = brief.parse(input)
  const selected = [],
    gaps = []
  if (photoshop) selected.push({ level: 0, id: 'ps-workbench' })
  if (scope === 'trace' || scope === 'split') {
    selected.push({ level: 0, id: 'ps-trace-layers' })
    if (request || s || p || technique) gaps.push('style-disabled-for-tracing')
    return { selected, gaps }
  }
  if (technique) selected.push({ level: 1, id: technique })
  const match = request && s && request.id === s.id && request.version === s.version && scope === s.scope
  if (request && !match) gaps.push('style-unavailable')
  if (match) {
    selected.push({ level: 2, id: s.id, version: s.version, skills: s.skills, grade: grade(s.evidence) })
    if (p && p.style === s.id && p.version === s.version && p.renderer === renderer)
      selected.push({ level: 3, id: p.id })
    else if (p) gaps.push('preset-incompatible')
  }
  return { selected, gaps }
}
