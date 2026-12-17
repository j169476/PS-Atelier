# M19–M22 Region and pixel algorithms

[简体中文](REGION.md) · **English**

[Module](../core/region.mjs) · [Parameter definitions](../core/region-schema.mjs) · [Regression tests](../test/region.test.mjs) · [Setup and verification](WORKFLOW.en.md#quick-start)

This module works on straight-alpha RGBA data in memory. Pass a full layer, a partial layer expanded to document size or a proposed composite. The algorithms read their inputs and return new images or masks. The calling code handles Photoshop document bindings, editable layer storage, rollback, saving and verification after reopening.

## Coordinates and pixels

- An image is `{width,height,data}` with four bytes per pixel in row-major RGBA order. Input may be a `Uint8ClampedArray` or `Uint8Array`. Image output is a `Uint8ClampedArray`. Masks have the same dimensions and one byte per pixel.
- The origin `[0,0]` is at the top left. The x axis points right and the y axis points down. An integer box `{left,top,right,bottom}` includes its left and top edges and excludes its right and bottom edges. It must lie within the canvas and have positive area. Pixel `[x,y]` is centered at `[x+0.5,y+0.5]`. Shapes, perspective transforms, grids and control points use geometric coordinates. Single-pixel sampling takes integer pixel indices.
- Weighted sampling accumulates premultiplied RGB and alpha, then returns straight colors. Hidden colors in fully transparent pixels cannot bleed into visible pixels. For averages and interpolation, RGB is set to zero when the resulting alpha rounds to zero. Where the edit weight is zero, the original target bytes are preserved, including hidden colors.
- Each dimension ranges from 1 to 262144, with at most 67108864 pixels per image. The calling project's resource limits, permissions and commit restrictions still apply. The algorithms operate directly on 8-bit channel values. They do no automatic conversion for ICC profiles, linear light, 16-bit data or HDR.

## M19 Previews and color sampling

`view(image, box, maxEdge)` scales a crop down proportionally to fit the long-edge limit. By default it retains the original size. The short edge rounds to the nearest integer, with a minimum of 1. Each output pixel weights the underlying source pixels by their exact areas of overlap. Use the actual output width and height to scale each axis independently. This accounts for rounding and preserves narrow strips along the right and bottom edges.

```js
import { view, sample } from './core/region.mjs'

const box = { left: 11, top: 19, right: 512, bottom: 328 }
const preview = view(image, box, 256)
const sx = (box.right - box.left) / preview.width
const sy = (box.bottom - box.top) / preview.height
const toDoc = (u, v) => [box.left + u * sx, box.top + v * sy]
const toPreview = (x, y) => [(x - box.left) / sx, (y - box.top) / sy]
const center = toDoc(21.5, 32.5)
const rgba = sample(image, center.map(Math.floor), 2)
```

`sample(image,[x,y],radius=0)` returns `[r,g,b,a]`. A nonnegative integer radius defines a square averaging window with side length `2*radius+1`. At canvas edges, the calculation uses the clipped area for both the samples and the denominator. A center outside the canvas is rejected. Compare a candidate and the final composite using the same document box and long-edge limit. Sample the original image for precise color values.

## M20 Selections and grayscale masks

`select(image,spec)` returns a full-canvas `Uint8Array`. Coverage ranges from 0 for unselected pixels to 255 for fully selected pixels. Each selection object in the examples can serve as a standalone `spec`.

| `kind` | Fields and behavior |
| --- | --- |
| `rect`, `ellipse` | `box` bounds the rectangle or ellipse. Rectangles have no half-pixel offset. |
| `polygon` | `points` holds 3–2048 absolute points. The contour closes automatically, uses the even-odd fill rule and may extend outside the canvas. |
| `bezier` | `knots` holds 2–512 triples of absolute points ordered as incoming handle, anchor and outgoing handle. The last outgoing and first incoming handles close the curve. For straight segments, place the corresponding handles on their anchors. |
| `alpha` | Copy the input alpha channel without thresholding. |
| `color` | `rgb` contains three bytes. Visible pixels within Euclidean RGB distance `tolerance` of this color receive full coverage. Coverage falls linearly to zero over the next `softness` units. Both parameters default to 0 and have a maximum of 442. Fully transparent pixels stay unselected. |
| `gray` | `values` contains row-major bytes for `box`. Its length must equal the area of the box and cannot exceed 1048576 values. Coverage outside the box is zero. |
| `rle` | Supply `box` and up to 131072 entries in `runs`. Each entry is `[positive integer length, byte value]`. Runs may cross rows. Their lengths must add up to the exact area of the box. |

```js
import { select } from './core/region.mjs'

const box = { left: 12, top: 10, right: 15, bottom: 12 }
const gray = { kind: 'gray', box, values: [0, 128, 128, 128, 255, 255] }
const rle = {
  kind: 'rle',
  box,
  runs: [
    [1, 0],
    [3, 128],
    [2, 255],
  ],
}
const lens = {
  kind: 'bezier',
  knots: [
    [
      [10, 50],
      [10, 30],
      [10, 10],
    ],
    [
      [60, 10],
      [60, 30],
      [60, 50],
    ],
  ],
}
const matte = select(image, {
  kind: 'polygon',
  points: [
    [3, 2],
    [66, 4],
    [55, 53],
    [3, 50],
  ],
  combine: [
    { op: 'add', selection: gray },
    { op: 'cut', selection: lens },
    { op: 'intersect', selection: { kind: 'color', rgb: [120, 105, 84], tolerance: 50, softness: 10 } },
  ],
  expand: 1,
  feather: 1.5,
})
```

1. Build the main shape. For ellipses, polygons and closed Bézier paths, each row uses eight evenly spaced sample heights and antialiases by horizontal coverage at each height. Curves use recursive subdivision from [pathGeometry](../core/drawing/path.mjs) with a tolerance of 1/16 px. Each contour allows up to 8388608 edge–scanline intersections. Curve subdivision has a separate recursion limit.
2. Process up to 16 single-shape operands in `combine` order. Each operand can have its own modifiers. Nested combinations are disallowed. For normalized coverages a and b, `add` takes the larger value, `cut` gives `a*(1-b)` and `intersect` gives `a*b`. Round back to a byte after each step.
3. Apply the main object's `expand`, `shrink`, `feather` and `inverse` in that order. Expansion and contraction use the maximum and minimum over a square window with an integer radius of 0–512. Feathering accepts fractional radii from 0 to 512. Each axis uses weights of `max(0, radius+1-distance)`, normalized by the available weights at the edges. Inversion replaces each byte with `255-v`. All modifiers default to off.

When extracting a layer, retain the original pixel positions and apply a separate mask to the original pixels. Multiplying already masked pixels by the same mask thins translucent edges.

## M21 Affine transforms, perspective, grids and local displacement

`warp(image,spec,mask?)` maps each destination pixel center back to a source position. The output retains the original dimensions. Without a mask, the operation covers the entire image. With a mask, coverage at the destination blends the original and warped pixels. Apply the same geometry and destination mask separately to related layers, all in document coordinates. Recompute successive previews from a fixed source to avoid losing detail through repeated resampling.

```js
import { warp } from './core/region.mjs'

const shift = { kind: 'affine', shift: [12, 0] }
const turn = { kind: 'affine', pivot: [32, 32], scale: [0.8, 1.2], rotate: 15, shift: [3, 2] }
const perspective = {
  kind: 'perspective',
  from: [
    [0, 0],
    [64, 0],
    [64, 64],
    [0, 64],
  ],
  to: [
    [8, 6],
    [55, 4],
    [63, 61],
    [2, 62],
  ],
}
const grid = {
  kind: 'grid',
  rows: 3,
  cols: 3,
  points: [
    [0, 0],
    [32, 0],
    [64, 0],
    [0, 32],
    [37, 29],
    [64, 32],
    [0, 64],
    [32, 64],
    [64, 64],
  ],
}
const push = {
  kind: 'push',
  pins: [{ from: [23.5, 29.5], to: [27.5, 26.5], radius: 18 }],
  fixed: [[20.5, 23.5]],
  sampling: 'bilinear',
}
const moved = warp(image, push, editableMask)
```

- `affine` uses the canvas center or `pivot` as the origin. It applies `scale` along the two axes, then `rotate` in clockwise degrees, then `shift`. Their defaults are `[1,1]`, 0 and `[0,0]`. Each scale factor has an absolute value of 1/128 to 128. Negative factors flip the corresponding axis.
- `perspective` takes convex quadrilaterals in `from` and `to`. Supply corresponding corners in top-left, top-right, bottom-right, bottom-left order. These points define a homography that applies to the full image. Pixels whose inverse projection falls behind the projective horizon become transparent. Use a destination mask to limit the warp to a region.
- `grid` divides the whole canvas evenly into `cols-1` columns and `rows-1` rows of cells. Each axis takes 2–33 nodes. Supply `rows*cols` destination `points` in row-major order. Each cell uses an inverse bilinear mapping. Pixels outside the boundary are transparent. On the inside, the outermost half pixel retains the edge color and alpha. The algorithm rejects folds, self-intersecting boundaries and excessive cell visits.
- `push` smoothly interpolates displacement around 1–64 destination points, each with a positive radius. The image is unchanged outside those radii. Up to 64 `fixed` points reduce nearby motion and lock the pixels containing them. All control points must lie inside the canvas. Source points must be distinct from one another, as must destination points. A destination cannot lie in a fixed pixel. For an exact pixel match, use center coordinates and set the destination mask to 255. Large displacements or crossing controls can stretch or duplicate patterns. Try a wider radius and inspect a crop.
- Each mode accepts `sampling`. The default `bicubic` uses Catmull–Rom interpolation. The `bilinear` option uses bilinear interpolation. Affine downscaling takes up to 4×4 subsamples per pixel. Off-canvas samples are transparent, subject to the grid edge rule above. Extreme reductions and fine textures can still alias.

## M22 Cloning, healing and local filters

`repair(target,source,spec,mask)` requires source and target images of equal dimensions and a mask. The images may be the same object, separate layers or composites. Reads always use the source as it existed at the start of the call, so overlapping clones never pick up newly written pixels. The weight is `mask[i]/255 * strength`. Strength ranges from 0 to 1 and defaults to 1, except for `mix`, which defaults to 0.5.

```js
import { repair, select } from './core/region.mjs'

const mask = select(target, {
  kind: 'rect',
  box: { left: 30, top: 9, right: 48, bottom: 32 },
  combine: [{ op: 'cut', selection: { kind: 'rect', box: { left: 37, top: 9, right: 39, bottom: 32 } } }],
})
const cloned = repair(target, composite, { kind: 'clone', shift: [20, 0] }, mask)
const healed = repair(target, composite, { kind: 'heal', shift: [20, 0] }, mask)
```

`shift` is the vector from source to destination. A shift of 20 px to the right copies source x=10 to destination x=30. Fractional shifts use bilinear interpolation. Except for smudging, if any nonzero mask pixel maps to a source sample center outside the image, the operation throws `SOURCE_OUT_OF_BOUNDS`. Allow extra sampling space because feathering can expand the nonzero region.

| `kind` | Fields and effect |
| --- | --- |
| `clone` | Requires `shift`. Replace RGBA according to the weight. A fully transparent source can clear the target. |
| `patch` | Requires `shift`. Composite the sampled color over the target using source alpha. Transparent source pixels preserve the target. |
| `heal` | Requires `shift`. For each four-connected component, fit an alpha-weighted plane to the RGB differences between the original target and the source along the outer edge. Correct the texture's tone and composite it. Fit along a line if the boundary is collinear. Fall back to `patch` if no boundary is visible. |
| `inpaint` | Solve the discrete Laplace equation with four neighbors inside an opaque boundary. The limit is 65,536 pixels to fill. Reject regions that touch the canvas edge, have a transparent boundary or fail to converge. Use this for small gaps in a continuous color field. Reconstruct structure on another layer. |
| `mix` | `shift` defaults to `[0,0]`. Blend premultiplied color and alpha according to strength. |
| `smudge` | Requires `shift`. Integrate samples along the reverse displacement, using up to 65 positions and stopping at the image edge. |
| `blur`, `sharpen` | The integer `radius` ranges from 1 to 128 and defaults to 2. A sliding square window computes an alpha-weighted average. Sharpening adds the difference between the original and the mean to the original color and retains the sampled alpha. |
| `dodge`, `burn` | Double or halve the sampled RGB, preserve sampled alpha and blend according to strength. |

Repairs use the specified sample positions. If an edge includes occlusion or abrupt changes, one color-difference plane may be a poor fit for the entire component. Split the mask or clone locally. A single smudge call can sample at most 268435456 positions in total.

## Run the local checks

Run `node --test test/region.test.mjs test/reader.test.mjs` from the project root. Tests cover noninteger downscaling and coordinate round trips, hidden colors in transparent pixels, grayscale masks and runs spanning rows, closed curves, pixelwise checks of expansion, contraction and feathering, perspective diagonal intersections, grid seams and translucent planes, fixed points, repeated operations, out-of-bounds rejection, occlusion protection and texture repairs with known expected results.

These checks use synthetic pixels and read-only interface tests. Actual PSD files, native Photoshop operations, save and reopen behavior and recovery across sessions require separate verification.
