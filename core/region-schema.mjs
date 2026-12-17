import { z } from 'zod'
import { boxSchema, byte, point } from './region-pixels.mjs'

const modifiers = {
  expand: z.int().min(0).max(512).optional(),
  shrink: z.int().min(0).max(512).optional(),
  feather: z.number().min(0).max(512).optional(),
  inverse: z.boolean().optional(),
}
const shapes = {
  rect: { box: boxSchema },
  ellipse: { box: boxSchema },
  polygon: { points: z.array(point).min(3).max(2048) },
  bezier: {
    knots: z
      .array(z.tuple([point, point, point]))
      .min(2)
      .max(512),
  },
  color: {
    rgb: z.tuple([byte, byte, byte]),
    tolerance: z.number().min(0).max(442).optional(),
    softness: z.number().min(0).max(442).optional(),
  },
  alpha: {},
  gray: { box: boxSchema, values: z.array(byte).min(1).max(1048576) },
  rle: {
    box: boxSchema,
    runs: z
      .array(z.tuple([z.int().min(1).max(67108864), byte]))
      .min(1)
      .max(131072),
  },
}
function variants(types, common = {}) {
  return z.discriminatedUnion(
    'kind',
    Object.entries(types).map(([kind, fields]) =>
      z.strictObject({ kind: z.literal(kind), ...fields, ...common })
    )
  )
}
const operand = variants(shapes, modifiers)
export const selectionSchema = variants(shapes, {
  ...modifiers,
  combine: z
    .array(
      z.strictObject({
        op: z.enum(['add', 'cut', 'intersect']),
        selection: operand,
      })
    )
    .max(16)
    .optional(),
})

const quad = z.tuple([point, point, point, point])
const side = z.int().min(2).max(33)
const factor = z.union([
  z
    .number()
    .min(-128)
    .max(-1 / 128),
  z
    .number()
    .min(1 / 128)
    .max(128),
])
export const warpSchema = variants(
  {
    affine: {
      shift: point.optional(),
      pivot: point.optional(),
      rotate: z.number().min(-36000).max(36000).optional(),
      scale: z.tuple([factor, factor]).optional(),
    },
    perspective: { from: quad, to: quad },
    grid: { rows: side, cols: side, points: z.array(point).min(4).max(1089) },
    push: {
      pins: z
        .array(z.strictObject({ from: point, to: point, radius: z.number().positive().max(262144) }))
        .min(1)
        .max(64),
      fixed: z.array(point).max(64).optional(),
    },
  },
  { sampling: z.enum(['bilinear', 'bicubic']).optional() }
)

const radius = z.int().min(1).max(128).optional()
export const repairSchema = variants(
  {
    clone: { shift: point },
    patch: { shift: point },
    heal: { shift: point },
    inpaint: {},
    smudge: { shift: point },
    mix: { shift: point.optional() },
    blur: { radius },
    sharpen: { radius },
    dodge: {},
    burn: {},
  },
  { strength: z.number().min(0).max(1).optional() }
)
