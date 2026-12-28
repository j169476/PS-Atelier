# PS Atelier

**简体中文** · [English](README.en.md)

PS Atelier 让 **Codex 通过 MCP 连接本机的 Adobe Photoshop**。Codex 通过标准输入输出（stdio）调用本地服务，服务通过 UXP 读取 Photoshop 文档、操作图层和绘制笔触。开发者可以用这些工具编写自己的 Skill 和工作流。

项目也支持离线处理 PNG 工程、导出分层 PSD，以及用模拟数据测试 MCP 接入。

## MCP 工具

下表汇总各后端的工具。当前会话可用的工具和读写范围取决于后端、启动参数和工程授权。

| 能力 | 工具 | 功能 |
| --- | --- | --- |
| 工作副本 | `ps_document` · `ps_export` | atelier 后端启用 `--native` 可单独查询桌面文档。加 `--workspace DIR` 可按相对路径导入 PNG、PSD，切换副本和导出已校验的新 PSD。 |
| 能力查询 | `ps_capabilities` · `ps_help` | 查询可用操作、权限和参数定义 |
| 文档与图层 | `ps_document` · `ps_inspect` | 管理工作副本，读取文档、图层和分组结构 |
| 预览与测量 | `ps_view` · `ps_preview` · `ps_measure` | 查看合成、单层和局部区域，取色或测距 |
| 编辑与绘制 | `ps_plan` · `ps_apply` | 规划并执行图层编辑、选区与蒙版操作、变形、局部修补和笔触绘制 |
| 画笔查询 | `ps_assets` · `ps_brush_groups` · `ps_brush_search` | 检查预设状态，按分组或关键词查找画笔 |
| 试笔与绘制 | `ps_brush_preview` · `ps_brush_plan` | 预览试笔效果，在 Studio 中用外部笔尖规划笔触 |
| 任务与版本 | `ps_job` · `ps_checkpoint` | 查询任务状态，管理可恢复的修订 |
| 校验与导出 | `ps_verify` · `ps_export` | 对比修改前后的结果，导出 PSD 或 PNG |

## 基础 Skill

- [ps-workbench](skills/ps-workbench/SKILL.zh-CN.md) 让 Codex 识别可用工具、限定操作范围、检查结果并处理异常。
- [ps-trace-layers](skills/ps-trace-layers/SKILL.zh-CN.md) 指导 Codex 临摹平面图、分配图层、修正局部缺陷并核对合成结果。

## 扩展接口

| 扩展方向 | 代码与文档 |
| --- | --- |
| 自定义 Skill | [基础 Skill](skills/) 提供目录结构和工具调用示例。 |
| 画笔来源 | [画笔接口](docs/BRUSHES.md) 可接入 Photoshop 已安装的预设或本地 `.brushset` 笔刷库。 |
| 绘画技法、画风与渲染预设 | [选择接口](scripts/select-style.mjs) 和 [匹配规则](core/skill-router.mjs) 按任务、版本和渲染器筛选扩展。公开版的扩展列表为空。 |
| MCP 工具与后端 | [服务入口](apps/mcp/main.mjs) 选择后端，[协议层](apps/mcp/server.mjs) 负责列出和调用工具，[适配器](adapters/) 连接 [Photoshop UXP 面板](apps/uxp/) 或 [本地处理模块](core/)。 |

仓库只附带上述两份基础 Skill，不包含图片、PSD 样稿、笔刷包或模型。

## 开发参考

运行环境为 Node.js 22+。原生模式会自动识别 Windows 上正在运行的 Photoshop 2024（`25.9.0`）或 2027（`28.0.0`）。每次只启动其中一个版本，使用 `ps_capabilities` 查看 `hostVersion`。MCP 服务在本机运行，客户端可能会将预览和工具结果发送给模型。

[接入与验证](docs/WORKFLOW.md#快速上手) · [Studio 面板](docs/STUDIO.md) · [工具参数](skills/ps-workbench/operations.zh-CN.md) · [区域算法](docs/REGION.md) · [运行限制](docs/WORKFLOW.md#工作边界) · [本地数据与安全](SECURITY.md) · [版本记录](CHANGELOG.md)

项目自有代码、文档和基础 Skill 采用 [MIT 许可](LICENSE)。依赖和外部工具沿用[各自的上游许可](THIRD_PARTY_NOTICES.md)。
