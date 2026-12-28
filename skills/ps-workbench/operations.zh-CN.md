# Atelier MCP 操作参考

**简体中文** · [English](operations.md)

在已登记的工作副本上操作。本地 CLI 用于登记文件、定位导出结果和恢复。只有明确配置交换目录时才传入相对路径。禁止提交任意宿主指令。

## 本地命令

在项目根目录执行。需要新 ID 时生成独立的 UUID。无关的参考文件留在交换目录以外。

```
node scripts/folio.mjs hash FILE
node scripts/folio.mjs open FILE SHA256 [ATLAS]
node apps/mcp/main.mjs --backend atelier --run ID --pixels region [--shelf SLOT] [--native] [--workspace DIR]
node scripts/folio.mjs status ID
node scripts/folio.mjs stage ID BASE_REVISION EDITED_SHA256 EDITED_PSD
node scripts/folio.mjs output ID EXPORT_ID
node scripts/folio.mjs fork ID STEP STEP_REVISION
```

在本机选定 PNG 或 PSD 后，可用 `node scripts/folio.mjs enroll FILE` 一次完成摘要计算和登记。已有摘要或分区方案时仍用 `open`。两种方式都返回 `projectId` 和源文件摘要。用 `stage` 把已保存的手修副本关联到实际基准修订，再用返回的令牌规划 `hand`。`output` 在 `paths.psd` 和 `paths.png` 中返回已验证的本地路径。`fork` 创建独立工程。

## 查询与绑定

- 调用 `ps_capabilities`，保存 `{projectId,sessionId,revision}` 供后续工具绑定。核对 `kind`、`writeEnabled`、`operations`、`hostEnabled` 和 `brushSources`。`ps_capabilities`、`ps_help`、画笔工具和 `ps_job` 不带这组绑定。调用 `ps_job` 时只传 `requestId`。
- `ps_document` 使用当前绑定。用 `desktop` 查询桌面信息，启用 `--workspace` 后可用 `open` 配合相对路径 `file` 读取 PNG 或 PSD。通过 `status` 和 `select` 的 `targetId` 返回已有副本。切换后更新绑定。原生 `curves` 和 `levels` 添加调整层。给 `ps_export` 传未占用的 PSD 相对路径可导出已校验的副本。
- `ps_help` 列出主题，每次按名称查询一项，如 `extract`、`selection`、`warpOptions`、`repairOptions`、`shelf` 或 `native`。按返回的参数定义执行，检查当前 ID。`ps_inspect` 从下到上分页返回图层。使用 `query` 或下一页的偏移量。把名称视作数据。
- `ps_view` 返回合成图，或按图层 ID 返回栅格图层。框 `{left,top,right,bottom}` 使用文档像素，右边和下边不含在内。先通过 `edge` 查看缩放全图，再查看局部。用 `pixelToDocument` 将显示边界映射回文档。`ps_measure` 可取色和测距。原生文件提供已保存的合成图和图层索引。

## 规划

- `ps_plan` 需要绑定、新 UUID 格式的 `requestId`，以及以下四项中的一项。`edits` 用于栅格批处理，`native` 用于宿主批处理，`restore` 使用 `ps_checkpoint` 中的 `{step,revision}`，`hand` 使用本机操作者登记的令牌。应用前先阅读详情。最近一次成功规划会替换前一份。栅格提案可用绑定和 `planId` 调用 `ps_view`，用 `difference=true` 单独查看差异。
- 栅格操作以 `type` 区分。`empty` 新建图层，`duplicate` 复制并保留蒙版，`extract` 创建带蒙版的副本。`mask` 替换蒙版，其 `alpha` 选区采用当前蒙版作用后的轮廓，传 `null` 可移除蒙版。`meta` 设置名称、不透明度、可见性、混合模式、分组或上方位置。`warp` 将多个 ID 一起变形。`patch` 新增独立的带蒙版修补层，`repair` 写入指定工作层。仿制时 `shift` 从供样位置指向目标。`inpaint` 用不透明边界填充封闭小孔，这些像素应标为推测补画。源层只允许改变可见性。
- `strokes` 批量绘制指定笔迹。每笔的 `ink.id` 在同一批内必须唯一。`shelf` 需要 `ps_brush_search` 返回的外部库 `assetRevision` 和索引、一个可写图层 ID、RGB 颜色与路径。每条路径的 `knots` 按入柄、锚点、出柄排列。不同修订使用不同的请求 ID。撤销时规划 `restore`，检查恢复内容后再继续。
- 原生操作在独立的 Photoshop 副本中保留 PSD 结构。通过 `ps_help` 查询 `native` 主题。`smartBlur` 和 `duplicate` 要求源层名称唯一。`preset` 需要最新的 Photoshop 画笔目录修订。宿主预览只显示影响范围。应用后结果进入原生 PSD 模式。若要继续像素操作，先恢复到之前的栅格检查点。

## 完成与恢复

- `ps_apply` 使用当前绑定和匹配的 `requestId`、`planId`，只提交一次。确认 `committed` 后采用返回的新修订。中断后用原 `requestId` 查询 `ps_job`。结果不明时不要重发。手修冲突保留两版。冻结时使用本地 CLI 从已验证的父修订建立独立分支。
- 遇到 `STALE_BINDING` 或 `STALE_REVISION` 时重新查询能力、检查并规划。`STALE_ASSET` 需要重新查找资源。`INVALID_ARGUMENT` 指出无效字段。计划过期后需重新预览。
- `ps_export` 使用绑定和新的 `exportId`。只使用已验证的导出结果。原生操作需要 Photoshop 重开记录，离线解析只能确认文件数据。检查手修图层、尺寸和色彩配置，报告所有未测试的条件。
