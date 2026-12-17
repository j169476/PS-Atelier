# PS Atelier

A local MCP server for Photoshop workflows. Inspect a document, plan a masked edit, check the change, and hand off a layered PSD.

PS Atelier 把图层检查、局部补画、拆层和 PSD 交付接入支持 stdio 的 MCP 客户端。你可以用自己的 PNG 先跑完一条离线流程，也可以接入本机 Photoshop 验证交付文件。

[快速上手](#快速上手) · [拆层与手修](docs/WORKFLOW.md) · [画笔接口](docs/BRUSHES.md) · [Studio 面板](docs/STUDIO.md) · [版本记录](CHANGELOG.md) · [许可](LICENSE)

## 选择工作方式

| 需求 | 入口 | 本机要求 |
| --- | --- | --- |
| 核对 MCP 接入和权限 | `mock` | Node.js，使用合成数据，默认关闭像素读取 |
| PNG 拆层、蒙版、变形、修补、导出 | `atelier` | Node.js，可离线运行，不依赖 Photoshop |
| 读取已保存 PSD、保留原生结构编辑副本 | `atelier`，原生编辑加 `--native` | 原生操作需要 Windows、Photoshop 25.9.0 和 Adobe UXP CLI |
| 查询和试用自己的画笔 | `brushes` 或工程的 `--shelf` | 外部库使用 Python 3.10+，原生预设使用 Photoshop |
| 在配对面板里反复修订 | `project` | [Studio 配对和恢复](docs/STUDIO.md) |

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
$hash = (node scripts/folio.mjs hash "$file" | ConvertFrom-Json).sha
$project = node scripts/folio.mjs open "$file" $hash | ConvertFrom-Json
$project.projectId
node scripts/folio.mjs status $project.projectId
```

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

## 两份基础 Skill

| Skill | 用途 |
| --- | --- |
| [ps-workbench](skills/ps-workbench/SKILL.md) | 工具调用、操作范围、配对、恢复和交付检查 |
| [ps-trace-layers](skills/ps-trace-layers/SKILL.md) | 临摹拆层、像素归属、局部缺陷检查和人工标注交接 |

使用 [Codex Skills](https://developers.openai.com/codex/skills/) 时，将这两个完整目录放进目标工作区的 `.agents/skills/`。若同名目录已存在，请先比较版本。安装 Skill 和配置 MCP 是两个独立步骤。装有 Codex CLI 的机器可用下列命令在临时环境验证发现和调用。

```powershell
npm.cmd run check:skill -- --metadata
npm.cmd run check:skill -- --region
```

公开版不附带绘画技法、画风包、笔刷预设、参考图、PSD 样稿或模型。扩展目录默认为空。画笔由操作者在本机显式接入，详情见[画笔接口](docs/BRUSHES.md)。

## 工作边界

- 平面图只能确定可见像素。被遮挡的区域需要补画，建议保留单独图层，区分原有细节和推测内容。
- PNG 工程支持单边至多 8192 像素、面积至多 12 × 1024² 像素、输入至多 80 MiB。原生 PSD 读取限 RGB 8 位 PSD v1，面积至多 32 × 1024² 像素、文件至多 768 MiB。不同操作还有各自的预算。
- 原生验证以 Windows 和 Photoshop 25.9.0 为准。其他版本、PSB、16 位、复杂智能对象和任意图层效果的往返兼容性未做通用保证。
- 将 `runtime/` 当作私人工作目录。里面可能包含原图、PSD、预览、工程记录与配对材料。不要提交、分享或直接改写它。详见[本地数据与安全](SECURITY.md)。

## 进一步阅读

[拆层和可逆编辑](docs/WORKFLOW.md) · [区域算法](docs/REGION.md) · [工具参数与恢复](skills/ps-workbench/operations.md) · [发布检查](docs/RELEASING.md)

项目自有代码、文档与两份基础 Skill 以 [MIT](LICENSE) 发布。依赖和外部工具保留各自的[上游许可](THIRD_PARTY_NOTICES.md)。本项目独立开发，Photoshop、UXP CLI 和第三方素材需自行准备。
