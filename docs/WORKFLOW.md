# 从平面图到可接手的 PSD

在仓库根目录执行命令。首次使用请先完成 [安装](../README.md#快速上手)。仅使用你有权处理的文件。以下示例只定义一块多边形区域，便于检查拆层、合成和回滚。

## 1. 把像素分给图层

准备一张宽高至少 128 像素的 8 位 PNG。先拿到哈希，再创建分区方案。下面的 PowerShell 用 UTF-8 无 BOM 保存 JSON，每次运行都使用新的本地目录。

```powershell
$file = (Resolve-Path -LiteralPath '.\input.png').Path
$hash = (node scripts/folio.mjs hash "$file" | ConvertFrom-Json).sha
$dir = Join-Path $PWD ("runtime/split-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$plan = Join-Path $dir 'parts.json'
$spec = @{
  source = $hash
  base = @{name = 'Background'}
  parts = @(
    @{name = 'Detail'; group = 'Foreground'
      selection = @{kind = 'polygon'; points = @(@(16,16),@(104,16),@(96,104),@(24,88))}}
  )
}
[IO.File]::WriteAllText($plan, ($spec | ConvertTo-Json -Depth 9), [Text.UTF8Encoding]::new($false))
$atlas = node scripts/folio.mjs atlas "$file" "$plan" "$dir/atlas" | ConvertFrom-Json
$job = node scripts/folio.mjs open "$file" $hash $atlas.atlas | ConvertFrom-Json
$job.projectId
node scripts/split-review.mjs $job.projectId "$dir/review.html"
```

用浏览器在本机打开生成的 `review.html` 检查归属。该文件包含原图像素，须留在本机。用这里的工程 ID 替换 [MCP 配置](../README.md#连接-mcp-客户端)里的占位符。

`parts` 从底到顶排列。覆盖至少半个像素的最高项取得该像素，剩余像素交给 `base`。每个像素只归一个图层，任何空分区都会被拒绝。同组图层连续排列。原图发生变化时重新计算哈希并检查区域，避免错用旧方案。

## 2. 通过 MCP 检查并提交

1. 调用 `ps_capabilities`，保存 `projectId`、`sessionId` 和 `revision`。确认 `kind` 为 `raster`，`operations` 有 `partition`。用 `ps_inspect` 核对图层。
2. 向 `ps_plan` 传入绑定字段、全新 UUID 格式的 `requestId` 和 `edits: [{"type":"partition"}]`。完整分区应作为登记工程的第一步。它会隐藏源层并建立互补的图层蒙版。
3. 用同一绑定和 `planId` 调用 `ps_view`，再设 `difference=true` 检查变化。分区合成应与登记的原图一致。还需单独查看边缘、孔洞和前后遮挡，避免把颜色分给错误的图层。
4. 确认范围后仅提交一次 `ps_apply`。携带绑定、相同的 `requestId` 与 `planId`。只在返回 `committed` 后使用新修订。结果不明时用原 `requestId` 查询 `ps_job`。
5. 需要修补时先向 `ps_help` 查询 `patch`、`repair`、`warp` 等操作。新画内容保持可切换，按计划区域核对变动。可见像素拆分和遮挡区补画分两次提交。
6. 用新 UUID 作为 `exportId` 调用 `ps_export`，检查 `verified`。同一个项目里用 `ps_checkpoint` 查看已经记录的修订。

本地查找导出文件。将占位符改为实际的导出 ID。

```powershell
$export = node scripts/folio.mjs output $job.projectId 'EXPORT_UUID' | ConvertFrom-Json
$export.path
```

目录中有 `master.psd` 和 `print.png`。栅格交付 PSD 默认选择顶层的 `Hand paint · 手修`。保留母版，另存手修工作件。可直接在该层试笔，无需合并图层组。

## 3. 需要 Photoshop 时

离线导出会回读 PSD 数据。若要让 Photoshop 实际打开副本，先按[原生环境](BRUSHES.md#photoshop-原生环境)准备开发服务，再运行下列命令。

```powershell
node scripts/check-delivery.mjs "$($export.path)/master.psd" "$($export.path)/print.png"
```

此命令针对本项目的栅格交付文件，检查图层、活动层、合成及宿主恢复。尺寸满足条件时，还会在一次性副本上试笔。不要对普通外来 PSD 假设存在同样的交付层。

## 4. 接回手修或建立分支

- 把手修副本登记到正确的基准修订。先执行 `node scripts/folio.mjs hash EDITED_PSD`，再执行 `node scripts/folio.mjs stage PROJECT_ID BASE_REVISION EDITED_SHA256 EDITED_PSD`。把返回的 token 作为 `ps_plan` 的 `hand` 字段，检查范围后再应用。
- 需要保留两种方案时，执行 `node scripts/folio.mjs fork PROJECT_ID STEP STEP_REVISION`。使用返回的新 ID 启动独立进程。
- 打开已有 PSD 时，直接用 `folio.mjs open` 加路径和哈希，不传分区方案。原生模式保留已有文件结构，可用命令受宿主和图层类型限制。不要将任意 PSD 转为扁平图再覆盖原件。

更多参数见 [Atelier 操作表](../skills/ps-workbench/operations.md) 和 [区域算法](REGION.md)。
