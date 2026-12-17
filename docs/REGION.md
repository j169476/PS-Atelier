# M19–M22 区域像素算法

**简体中文** · [English](REGION.en.md)

[模块入口](../core/region.mjs) · [参数定义](../core/region-schema.mjs) · [回归测试](../test/region.test.mjs) · [运行与验证](WORKFLOW.md#快速上手)

这一层只处理内存里的直通 RGBA，供调用者将完整图层、局部图层扩展到文档尺寸后的结果或候选合成传入。所有算法只读输入，返回新的图像或蒙版。Photoshop 文档绑定、可编辑图层的存储、历史回滚、保存和重开复验由上层处理。

## 坐标和像素

- 图像为 `{width,height,data}`，每像素 4 字节，行优先，通道按 R、G、B、A 排列。输入接受 `Uint8ClampedArray` 和 `Uint8Array`，输出为 `Uint8ClampedArray`。蒙版是每像素 1 字节的同尺寸数组。
- 文档左上角为 `[0,0]`，x 向右，y 向下。整数框 `{left,top,right,bottom}` 包含左、上边，排除右、下边，必须在画布内且有面积。像素 `[x,y]` 的几何中心是 `[x+0.5,y+0.5]`。形状、透视、网格和控制点使用几何坐标，单点取色使用整数像素下标。
- 加权采样在预乘空间累加 RGB 和透明度，输出时恢复直通颜色。完全透明像素的隐藏色不会渗入可见像素。平均值和插值结果若透明度舍入到 0，RGB 归零。零权重保护区直接保留目标的原始字节，包括隐藏色。
- 每个维度 1 到 262144，图像至多 67108864 像素。调用端的项目预算、权限和提交限制仍然适用。算法对输入的 8 位通道值计算，不自动转换 ICC、线性光、16 位或 HDR。

## M19 局部预览和取色

`view(image, box, maxEdge)` 按长边上限等比缩小，默认保持原尺寸，短边四舍五入且至少为 1。每个输出像素按覆盖源像素的精确面积加权。长宽不能整除时，按两个实际尺寸分别换算，右下边不会漏掉窄条。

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

`sample(image,[x,y],radius=0)` 返回 `[r,g,b,a]`。非负整数半径指定边长 `2*radius+1` 的方形平均窗口。边缘窗口裁到画布，分母只计实际面积。中心越界会拒绝请求。比较候选和最终合成时使用同一文档框和相同长边，精确取色应回到原始图像。

## M20 选区和灰度蒙版

`select(image,spec)` 返回整幅 `Uint8Array`。0 表示不选，255 表示全选。以下示例中的对象均可独立作为 `spec`。

| kind              | 字段与行为                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `rect`、`ellipse` | `box` 为矩形或椭圆外接框。矩形没有半像素偏移。                                                                                              |
| `polygon`         | `points` 为 3 到 2048 个绝对点。自动闭合，以奇偶规则填充，允许超出画布。                                                                    |
| `bezier`          | `knots` 为 2 到 512 个三元组，每个依次是入柄、锚点、出柄的绝对点。末点出柄与首点入柄参与闭合。直线段可让相应的柄与锚点重合。                |
| `alpha`           | 直接取输入的透明度，不做阈值化。                                                                                                            |
| `color`           | `rgb` 为 3 个字节。可见像素距该色的 RGB 欧氏距离在 `tolerance` 内全选，再于 `softness` 内线性降至 0。两者默认 0，上限 442。全透明像素不选。 |
| `gray`            | `box` 里的行优先字节序列 `values`，长度必须等于框面积，至多 1048576 个值。框外为 0。                                                        |
| `rle`             | `box` 和至多 131072 组 `runs`。每组为 `[正整数长度,字节值]`，可跨行，长度之和严格等于框面积。                                               |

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

1. 先生成主形状。椭圆、多边形和闭合贝塞尔路径每行取 8 个等距高度，每个高度按水平覆盖长度抗锯齿。曲线沿用 [pathGeometry](../core/drawing/path.mjs) 的递归细分，容差 1/16 px。单个轮廓最多处理 8388608 次边与扫描线的相交，曲线细分另有递归预算。
2. 按 `combine` 的顺序处理至多 16 个单形状操作数。每个操作数可独立修改、不能再嵌套组合。归一化覆盖率为 a、b 时，`add` 取最大值，`cut` 取 `a*(1-b)`，`intersect` 取 `a*b`。每步舍入回字节。
3. 最后依次应用主对象的 `expand`、`shrink`、`feather` 和 `inverse`。扩缩分别是方形窗口最大值和最小值，半径为 0 到 512 的整数。羽化半径支持 0 到 512 的小数，水平和垂直分别按 `max(0, radius+1-距离)` 加权，边缘按实际权重归一。反选将每个字节替换为 `255-v`。默认无修改。

提取图层时应以原始像素配独立蒙版，保留文档位置。已应用蒙版的图像再乘同一蒙版会使半透明边缘变薄。

## M21 仿射、透视、网格和局部推移

`warp(image,spec,mask?)` 在目标像素中心逆向寻找源位置，结果保持原尺寸。省略蒙版时处理全图。若提供蒙版，按目标位置混合原像素与结果。将同一组几何参数、同一份目标蒙版分别应用到关联层，所有层必须共享文档坐标。连续预览应从固定原始数据重算，逐次重采样会损失细节。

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

- `affine` 从画布中心或 `pivot` 出发，先沿两轴 `scale`，再按顺时针角度 `rotate`，最后 `shift`。默认分别为 `[1,1]`、0、`[0,0]`。两轴比例的绝对值各为 1/128 至 128，负值翻转。
- `perspective` 的 `from` 和 `to` 都按左上、右上、右下、左下的对应顺序给出凸四边形。单应矩阵作用于整幅图，四边形只定义映射。反向投影落到投影地平线背面的像素透明。局部变形可配目标蒙版。
- `grid` 把完整画布沿宽高等分成 `cols-1` 列、`rows-1` 行。两维节点数各为 2 到 33。目标节点 `points` 按行排列，共 `rows*cols` 个。每格解双线性逆映射，边界外透明，边界内最外半像素延用边缘颜色和透明度。拒绝翻折、相交外框和过量单元遍历。
- `push` 以 1 到 64 个目标点为中心，在各自正半径内按距离平滑插值位移，半径外恢复原图。最多 64 个 `fixed` 点抑制附近位移，并锁住该点所在像素。控制点需在画布内。源点之间、目标点之间不能重复，目标不能落在固定像素内。需要精确对应的像素请写中心坐标并确保目标蒙版为 255。过大的位移或彼此交错的控制点可能拉伸或重复图案，建议用更宽的半径并核对局部预览。
- 各模式可选 `sampling`，默认 `bicubic` 使用 Catmull–Rom 双三次，`bilinear` 使用双线性。仿射缩小时每像素最多再取 4×4 个子样本。画布外使用透明背景，网格内侧边界有上述延拓。极端缩小或细密纹理仍可能混叠。

## M22 仿制、修复和局部滤镜

`repair(target,source,spec,mask)` 要求目标与源同尺寸，蒙版必填。可传同一对象或不同图层、合成。读取总是来自本次调用开始时的源，重叠仿制不会把刚写入的像素再复制到后面。权重为 `mask[i]/255 * strength`。强度 0 到 1，默认 1，混色默认 0.5。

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

`shift` 是源到目标的向量。例如右移 20 px 将源 x=10 取到目标 x=30。非整数位移使用双线性插值。除涂抹外，任何非零蒙版像素对应的源采样中心越出原图都会抛出 `SOURCE_OUT_OF_BOUNDS`。羽化可能扩大非零范围，需预留取样余量。

| kind              | 字段和效果                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clone`           | 必填 `shift`。按权重替换 RGBA。完全透明的源可清空目标。                                                                                                       |
| `patch`           | 必填 `shift`。将供样颜色按源透明度覆盖到目标上。透明的源保留原目标。                                                                                          |
| `heal`            | 必填 `shift`。按四连通区独立拟合原目标与供样在外沿的 RGB 差值平面，用透明度加权，再校正纹理色调并覆盖。边界只有一条线时沿该线拟合，无可见边界时退回 `patch`。 |
| `inpaint` | 在不透明边界内按四邻域解离散拉普拉斯方程。最多 65,536 个待填点。触边、边界透明或未收敛时拒绝。仅适用于小范围连续底色，结构须另层补画。 |
| `mix`             | `shift` 默认 `[0,0]`，按强度混合预乘颜色与透明度。                                                                                                            |
| `smudge`          | 必填 `shift`。沿反向位移积分供样，最多 65 个位置，越界处截断。                                                                                                |
| `blur`、`sharpen` | 整数 `radius` 取 1 到 128，默认 2。方形滑动窗口按透明度平均。锐化使用原色加原色与均值的差，并保留供样透明度。                                                 |
| `dodge`、`burn`   | 将供样 RGB 倍增或减半，保留供样透明度，再按强度混合。                                                                                                         |

修复依赖已经指定的供样位置。边缘包含遮挡或突变时，单个连通区的色差平面可能不合适。可拆分蒙版或改用局部仿制。涂抹单次累计采样不超过 268435456 个位置。

## 本地复验

在工程目录运行 `node --test test/region.test.mjs test/reader.test.mjs`。测试覆盖非整比缩图和坐标往返、全透明隐藏色、灰度与游程跨行、闭合曲线、逐点对照扩缩和羽化、透视对角线交点、网格接缝及半透明平面、局部固定点、重复操作、越界拒绝、遮挡保护和有标准答案的纹理修补。

这些检查使用合成像素数据和只读接口测试。真实 PSD、Photoshop 原生操作、保存重开与跨会话恢复需要各自的交付证据。
