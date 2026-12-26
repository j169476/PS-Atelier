# 画笔由本机提供

**简体中文** · [English](BRUSHES.en.md)

公开版只提供接口。项目不附带笔刷包、笔尖、作者样张、画风预设、缓存或已挂载的默认笔刷库。没有设置画笔来源时，可使用基础的几何与像素操作。

## 外部库

支持操作者提供的本地 `.brushset`。需要 Python 3.10+ 标准库，Windows 使用 `python`，其他平台使用 `python3`。不要把外部库放进源码目录。

```powershell
node scripts/brushes.mjs mount localink "D:\Brushes\example.brushset"
node scripts/brushes.mjs groups localink
node scripts/brushes.mjs search localink '{"keyword":"ink","limit":4}'
node apps/mcp/main.mjs --backend brushes --pixels region --shelf localink
```

以上命令使用 PowerShell 7.3+ 的原生命令参数传递。旧版终端如果改变 JSON 引号，请直接通过 MCP 客户端传参。作为工程中的画笔来源，在 Atelier 启动参数末尾增加 `--shelf localink`。

- 挂载写入 `runtime/brushes-localink.local`，保存本地路径和使用标签。别名以小写字母开头，最长 32 个字符，后续可用小写字母、数字、短横线与下划线。
- 同名重新挂载可换包，旧选择失效。换包后重新查询，并核对版本和序号。省略 `--shelf` 即可停止向该进程提供外部库。
- 解析器只使用支持的内嵌数据。文件上限 64 MiB。外部笔迹为近似呈现，缺失笔尖、动态参数和应用专属引擎都可能影响表现。
- 原生试笔和部分面板会按宿主版本检查简体中文版内置「硬边圆」「硬边圆压力大小」的名称和完整工具设置，校验信息不含笔尖或预设文件。其他语言或自定义设置可能无法通过。先确认 `ps_brush_search` 返回 `ready: true`，换版后重新查询 `assetRevision`。
- `.abr` 由用户自行安装到 Photoshop，借助原生接口使用。外部库解析器不读取 `.abr`。

## Photoshop 原生环境

原生写入、试笔和重开验收已在 Windows 上的 Photoshop 2024（`25.9.0`）和 2027（`28.0.0`）通过。需要自行安装 [Adobe UXP Developer Tools CLI](https://github.com/adobe-uxp/devtools-cli/blob/ef7e127b0e234e82b94d94e0c18443f3a738f929/packages/uxp-devtools-cli/README.md)，按 Adobe 指引启用开发者模式并完成权限确认。该设置会影响系统。使用普通 PNG 工程无需启用。

将下面的路径改成可信安装中的 JavaScript 入口。此变量由本机操作者配置，使用 GUI 客户端时需让 MCP 子进程继承该值。默认位置是本地的 `runtime/uxp-cli-src/packages/uxp-devtools-cli/src/uxp.js`。

```powershell
$env:PS_ATELIER_UXP_CLI = 'D:\Tools\devtools-cli\packages\uxp-devtools-cli\src\uxp.js'
node "$env:PS_ATELIER_UXP_CLI" help
node apps/mcp/main.mjs --backend brushes --pixels region --native
```

请先启动其中一个版本，保存正在编辑的文件，并保持本地开发服务端口 14001 可用。脚本会在需要时启动服务并加载测试用 UXP 插件。不要同时运行 Studio、其他调试服务或操作宿主。只在信任客户端及工程时给 Atelier 增加 `--native`。已经启动的 MCP 进程需要重新连接。

`ps_capabilities` 中的 `hostVersion` 来自运行中的程序，无法读取时为 `null`。执行时以 Adobe UXP 连接和回执为准。可用 `node scripts/check-folio.mjs --native` 在独立工程上测试双画笔预览、参数恢复、原生编辑和重开。

## 调用顺序

1. `ps_capabilities` 确认本次可用来源。使用 `ps_brush_groups` 发现组，使用 `ps_brush_search` 分页。原生查询优先给出组名，默认筛选 MCP 组，重名时用 groupKey。
2. 用 `assetRevision` 和零起始序号固定结果。需要查看样张时对少量候选调用 `ps_brush_preview`。作者预览、近似笔迹和宿主试笔各有不同，样张在客户端可见。
3. 笔刷选择与大小、不透明度、流量、角度和硬度分开。按实际来源支持的参数执行，硬度只用于兼容的圆头笔刷。
4. 发生版本过期、恢复失败或宿主繁忙时，先检查服务和画笔状态，重新查询。不要自动清空、替换或重新安装用户的预设。
