import { readSmall } from '../adapters/store.mjs'
import { resolve, join } from 'node:path'
import { credentials } from '../adapters/identity.mjs'
import { createBook, openBook, forkBook, imageBook, uuid, put } from '../adapters/project-book.mjs'
import { maxBytes, sha } from '../adapters/edition.mjs'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { prepareEdit } from '../adapters/project-edit.mjs'
import { PNG } from 'pngjs'
import { area, width, height } from '../core/pixels.mjs'
import { demand, offset, union } from '../core/studio.mjs'
const [action, pair, ...args] = process.argv.slice(2)
const source = async (f) => readSmall(resolve(f), maxBytes)
if (action === 'inspect') {
  const { size, dpi, source: hash, layers, paths } = imageBook(await source(args[0]))
  console.log(JSON.stringify({ size, dpi, hash, layers, paths: paths.map((p) => p.name) }, null, 2))
} else {
  const opts = await credentials(pair, 'region', false, false, false, false, true)
  if (action === 'new') {
    const [w, h, dpi = '72', base = 'white'] = args
    demand(['white', 'transparent'].includes(base))
    console.log(
      await createBook(opts, { width: +w, height: +h, dpi: +dpi, transparent: base === 'transparent' })
    )
  } else if (action === 'import') {
    const [file, pin, ...ids] = args
    const data = await source(file)
    demand(sha(data) === pin, 'STALE_REVISION')
    console.log(await createBook(opts, { writable: ids.map(Number) }, data))
  } else {
    const [id, file, pin] = args,
      book = await openBook(opts, uuid(id)),
      head = await book.current()
    if (action === 'status') console.log(JSON.stringify({ id, ...head, base: book.base }, null, 2))
    else if (action === 'trial') {
      const [, stroke, property, value, reason] = args
      demand(
        reason?.length &&
          reason.length <= 500 &&
          ['hardness', 'grain', 'opacity', 'aspect', 'spacing'].includes(property),
        'INVALID_TRIAL'
      )
      const binding = head.bindings.find((b) => b.steps.some((s) => s.ink?.id === stroke))
      demand(binding && !head.frozen, 'INVALID_STROKE')
      const { ink, widths, tip } = binding.steps.find((s) => s.ink?.id === stroke)
      const brush = { ink: { ...ink, [property]: Number(value) }, widths, tip }
      demand(ink[property] !== brush.ink[property], 'UNCHANGED_BRUSH')
      const plan = await prepareEdit(book, head, { kind: 'brush', stroke, brush })
      const old = plan.before.planes.get(binding.id),
        next = plan.ops.find((o) => o.id === binding.id)
      const b = union(old.box, next.box)
      function image(box, data) {
        const out = Buffer.alloc(area(b) * 4)
        for (let y = box.top; y < box.bottom; y++)
          out.set(data.subarray(offset(box, box.left, y), offset(box, box.right, y)), offset(b, box.left, y))
        return (
          'data:image/png;base64,' +
          PNG.sync.write({ width: width(b), height: height(b), data: out }).toString('base64')
        )
      }
      const reference = image(old.box, old.data),
        result = image(next.box, next.rgba)
      demand(reference !== result, 'NO_VISIBLE_CHANGE')
      const variable = property + ' ' + ink[property] + ' → ' + brush.ink[property]
      const preset = {
        variable,
        reason,
        reference,
        images: [reference, result],
        names: ['Original', variable],
        recipes: [{ ink, widths, tip }, brush],
      }
      const template = await readFile(new URL('./studio-review.html', import.meta.url), 'utf8')
      demand(template.includes('/*STUDIO*/ null'), 'REVIEW_TEMPLATE')
      const dir = join(book.base, 'trial-' + randomUUID())
      await mkdir(dir)
      await book.save(dir, 'trial', {
        revision: head.revision,
        box: b,
        original: { ink, widths, tip },
        edit: plan.e,
        variable,
        reason,
      })
      await put(
        join(dir, 'review.html'),
        template.replace('/*STUDIO*/ null', () => JSON.stringify(preset).replaceAll('<', '\\\\u003c'))
      )
      console.log(dir)
    } else if (action === 'stage') {
      demand(!head.frozen && head.source, 'UNKNOWN')
      const data = await source(file)
      demand(sha(data) === pin, 'STALE_REVISION')
      const ticket = randomUUID(),
        dir = join(book.base, 'input-' + ticket)
      await mkdir(dir)
      await put(join(dir, 'saved.psd'), data)
      await book.save(dir, 'input', { ticket, pin, parent: head.revision })
      console.log(ticket)
    } else if (action === 'fork') {
      console.log(await forkBook(opts, book, +file, pin))
    } else throw Error('UNKNOWN_ACTION')
  }
  opts.secret.fill(0)
}
