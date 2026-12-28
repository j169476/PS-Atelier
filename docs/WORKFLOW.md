# 接入与验证

**简体中文** · [English](WORKFLOW.en.md)

## 选择工作方式

| 需求 | 入口 | 本机要求 |
| --- | --- | --- |
| 核对 MCP 接入和权限 | `mock` | Node.js，使用合成数据，默认关闭像素读取 |
| PNG 拆层、蒙版、变形、修补、导出 | `atelier` | Node.js，可离线运行，不依赖 Photoshop |
| 读取已保存 PSD、保留原生结构编辑副本 | `atelier`，原生编辑加 `--native` | 原生操作需要 Windows、Photoshop 2024（25.9.0）或 2027（28.0.0）及 Adobe UXP CLI |
| 查询和试用自己的画笔 | `brushes` 或工程的 `--shelf` | 外部库使用 Python 3.10+，原生预设使用 Photoshop |
| 在配对面板里反复修订 | `project` | [Studio 配对和恢复](STUDIO.md) |

## 快速上手

安装 Node.js 22 或更新版本及 npm。以下为 PowerShell 命令。也可以下载 [Release 源码包](https://github.com/j169476/PS-Atelier/releases/latest)，解压后从安装依赖这一步开始。

```powershell
git clone https://github.com/j169476/PS-Atelier.git
Set-Location PS-Atelier
npm.cmd ci --ignore-scripts
npm.cmd run check:folio
```

最后一条命令使用本地生成的数据启动实际的 stdio 服务，测试局部修补、选区、变形、1,000 条笔迹、导出和断线重连。输出中的 `M27 passed` 表示离线流程通过。测试文件只写入 `runtime/`。常规用例可用 `npm.cmd test` 运行，完整测试还需要 Python 3.10+ 和创建文件链接的权限。

### 登记自己的 PNG

先在本机选一份你有权使用的 8 位 PNG。保留原件，登记时会创建单独的工程。

```powershell
$file = (Resolve-Path -LiteralPath '.\input.png').Path
$project = node scripts/folio.mjs enroll "$file" | ConvertFrom-Json
$project.projectId
$project.source
node scripts/folio.mjs status $project.projectId
```

`enroll` 仅供本机操作者使用。它对选定的 PNG 或 PSD 计算 SHA-256，登记时复核并在 `source` 返回摘要。每次运行都会新建工程。若需匹配事先确认的摘要或使用分区方案，仍用 `node scripts/folio.mjs open FILE SHA256 [ATLAS]`。连接 MCP 只需工程 ID，文件路径留在本机。

### 连接 MCP 客户端

将工作目录设为仓库根目录。把下面的路径和工程 ID 换成上一步的本机值。客户端会管理进程，手动启动同一命令时它会等待标准输入。配置示例采用 [Codex MCP](https://developers.openai.com/codex/mcp/) 的 TOML 格式。

```toml
[mcp_servers.ps_atelier]
command = "node"
cwd = "D:/Tools/PS-Atelier"
args = ["apps/mcp/main.mjs", "--backend", "atelier", "--run", "YOUR_PROJECT_ID", "--pixels", "region"]
```

第一次可以让助手做一次只读检查。

> 读取 ps_capabilities 和 ps_inspect，说明工程类型、可写图层和当前修订。查看一处局部，列出建议保留的区域。暂不提交修改。

`--pixels region` 允许读取像素，也可返回缩放后的全图。Atelier 支持写入已登记工程。需要完全隔离的接入演练时请使用 `node apps/mcp/main.mjs --backend mock --pixels none`。服务在本机运行，预览和工具结果仍可能由 MCP 客户端转发给所用的模型。请按素材授权范围选择客户端和模型。

### 安装基础 Skill

使用 [Codex Skills](https://developers.openai.com/codex/skills/) 时，将 [ps-workbench](../skills/ps-workbench/) 和 [ps-trace-layers](../skills/ps-trace-layers/) 两个完整目录放进目标工作区的 `.agents/skills/`。若同名目录已存在，请先比较版本。安装 Skill 和配置 MCP 是两个独立步骤。装有 Codex CLI 的机器可用下列命令在临时环境验证发现和调用。

```powershell
npm.cmd run check:skill -- --metadata
npm.cmd run check:skill -- --region
```

## 切换工作副本

在 atelier 后端启动参数中添加 `--workspace` 和一个已存在的绝对目录，即可启用文件交换。只选择可信的本机目录。未配置时可用 `node scripts/folio.mjs enroll FILE` 登记后携带新 ID 重启服务。

1. 用 `ps_capabilities` 核对 `isolated.sourceName`、摘要、尺寸及 `projectId`。旧工程可能没有来源文件名，初始工程没有当前会话的相对路径。`desktop.hostDetected` 表示检测到宿主进程。开启 `--native` 后，可用 `ps_document` 的 `action="desktop"` 明确读取桌面前台文档的时间、ID、名称、尺寸、未保存状态及目录内路径。所有修改都指向隔离副本。
2. 每次文档操作携带当前 `projectId`、`sessionId`、`revision`。用 `action="open", file="art/source.png"` 复制磁盘文件，也支持已保存的 RGB 八位 PSD，可用 `sha` 锁定 SHA-256。不会带入未保存的内容。相对路径使用正斜杠，目录须已存在，拒绝链接、隐藏路径及越界。`status` 列出本会话副本，`select` 配合 `targetId` 切回其中一份。切换后采用新绑定，旧计划失效。含初始工程共可使用 128 份副本。
3. `ps_plan.requestId` 使用新 UUID。原生批次可以创建可编辑的 RGB 复合通道调整层，例如 `[{"type":"curves","name":"Tone","points":[[0,0],[96,111],[255,255]]},{"type":"levels","name":"Range","input":[10,245],"gamma":0.97,"output":[0,255]}]`。曲线接受 2 至 16 个八位整数点，横坐标递增。色阶端点递增，伽马范围 0.10 至 9.99，最多两位小数。核对范围后只提交一次，检查原生重开记录。
4. `ps_export` 携带最新绑定、新 UUID 格式的 `exportId`，可加 `file="art/output.psd"`。从 `published` 核对解码尺寸、图层数及摘要。禁止覆盖已有文件，结果未确认时先检查磁盘。再次打开该路径可独立解析 PSD。Photoshop 重开的证据来自原生编辑回执。

## 工作边界

- 平面图只能确定可见像素。被遮挡的区域需要补画，建议保留单独图层，区分原有细节和推测内容。
- PNG 工程支持单边至多 8192 像素、面积至多 12 × 1024² 像素、输入至多 80 MiB。原生 PSD 读取限 RGB 8 位 PSD v1，面积至多 32 × 1024² 像素、文件至多 768 MiB。不同操作还有各自的预算。
- Windows 原生模式支持两个经实测的版本 `25.9.0` 和 `28.0.0`。只打开一个版本，MCP 会自动识别，执行时再用 UXP 核对。`ps_capabilities` 返回 `hostVersion` 和 `supportedHostVersions`。无法确认宿主、同时打开多个版本或版本未获支持时会停止原生操作。其他版本、PSB、16 位、复杂智能对象和任意图层效果的往返兼容性未做通用保证。
- 将 `runtime/` 当作私人工作目录。里面可能包含原图、PSD、预览、工程记录与配对材料。不要提交、分享或直接改写它。详见[本地数据与安全](../SECURITY.md)。

## 拆层示例

在仓库根目录执行命令。以下示例单独登记一个带分区方案的工程，可跳过前面的「登记自己的 PNG」。仅使用你有权处理的文件。

### 1. 把像素分给图层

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

用浏览器在本机打开生成的 `review.html` 检查归属。该文件包含原图像素，须留在本机。用这里的工程 ID 替换 [MCP 配置](#连接-mcp-客户端)里的占位符。

`parts` 从底到顶排列。覆盖至少半个像素的最高项取得该像素，剩余像素交给 `base`。每个像素只归一个图层，任何空分区都会被拒绝。同组图层连续排列。原图发生变化时重新计算哈希并检查区域，避免错用旧方案。

### 2. 通过 MCP 检查并提交

1. 调用 `ps_capabilities`，保存 `projectId`、`sessionId` 和 `revision`。确认 `kind` 为 `raster`，`operations` 有 `partition`。用 `ps_inspect` 核对图层。
2. 向 `ps_plan` 传入绑定字段、全新 UUID 格式的 `requestId` 和 `edits: [{"type":"partition"}]`。完整分区应作为登记工程的第一步。它会隐藏源层并建立互补的图层蒙版。
3. 用同一绑定和 `planId` 调用 `ps_view`，再设 `difference=true` 检查变化。分区合成应与登记的原图一致。还需单独查看边缘、孔洞和前后遮挡，避免把颜色分给错误的图层。
4. 确认范围后仅提交一次 `ps_apply`。携带绑定、相同的 `requestId` 与 `planId`。只在返回 `committed` 后使用新修订。结果不明时用原 `requestId` 查询 `ps_job`。
5. 需要修补时先向 `ps_help` 查询 `patch`、`repair`、`warp` 等操作。新画内容保持可切换，按计划区域核对变动。可见像素拆分和遮挡区补画分两次提交。
6. 用新 UUID 作为 `exportId` 调用 `ps_export`，检查 `verified`。同一个项目里用 `ps_checkpoint` 查看已经记录的修订。

本地查找导出文件。将占位符改为实际的导出 ID。

```powershell
$export = node scripts/folio.mjs output $job.projectId 'EXPORT_UUID' | ConvertFrom-Json
$export.paths.psd
$export.paths.png
```

`output` 复核 `master.psd` 和 `print.png` 的摘要后返回两个绝对路径。`$export.path` 仍为导出目录。栅格交付 PSD 默认选择顶层的 `Hand paint · 手修`。保留母版，另存手修工作件。可直接在该层试笔，无需合并图层组。

### 3. 需要 Photoshop 时

离线导出会回读 PSD 数据。若要让 Photoshop 实际打开副本，先按[原生环境](BRUSHES.md#photoshop-原生环境)准备开发服务，再运行下列命令。

```powershell
node scripts/check-delivery.mjs $export.paths.psd $export.paths.png
```

此命令针对本项目的栅格交付文件，检查图层、活动层、合成及宿主恢复。尺寸满足条件时，还会在一次性副本上试笔。不要对普通外来 PSD 假设存在同样的交付层。

### 4. 接回手修或建立分支

- 把手修副本登记到正确的基准修订。先执行 `node scripts/folio.mjs hash EDITED_PSD`，再执行 `node scripts/folio.mjs stage PROJECT_ID BASE_REVISION EDITED_SHA256 EDITED_PSD`。把返回的 token 作为 `ps_plan` 的 `hand` 字段，检查范围后再应用。
- 需要保留两种方案时，执行 `node scripts/folio.mjs fork PROJECT_ID STEP STEP_REVISION`。使用返回的新 ID 启动独立进程。
- 打开已有 PSD 时，直接用 `folio.mjs open` 加路径和哈希，不传分区方案。原生模式保留已有文件结构，可用命令受宿主和图层类型限制。不要将任意 PSD 转为扁平图再覆盖原件。

更多参数见 [Atelier 操作表](../skills/ps-workbench/operations.zh-CN.md) 和 [区域算法](REGION.md)。
