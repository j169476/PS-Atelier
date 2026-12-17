// Loaded only for an opted-in paint bridge. No host globals in the geometry.
import { createHash } from 'node:crypto'
import clipper from 'clipper-lib'
import { outlineGeometry } from '../core/drawing/outline.mjs'
import { pathGeometry } from '../core/drawing/path.mjs'

export const compileOutline = outlineGeometry(pathGeometry(), clipper, (s) =>
  createHash('sha512').update(s).digest('hex')
)
