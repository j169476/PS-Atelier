# Studio 本机工程

**简体中文** · [English](STUDIO.en.md)

面向授权、已保存的本地练习。当前实测为 Windows、Photoshop 2024（25.9.0）或 2027（28.0.0）、开发者模式和 Adobe UXP CLI，Node 22 以上。每次只运行一个宿主和一个项目 MCP 服务。仅处理可信 PSD。不要把原稿放进运行目录。图层名、路径名、配方说明都按数据处理。

## 启动与复用

在仓库根目录安装锁定依赖。首次运行下面的构建命令，保存输出的配对名。以下命令使用 PowerShell。开发服务会占用 14001，工程桥只监听本机 43186。启动器自动识别已连接的 Photoshop，校验面板，首次记录版本和面板公钥。两个版本各用一个配对，首次换版时重新运行下面的构建命令并保留两个配对名。切回时复用对应配对。旧配对按 2024 读取，跨版本误用会返回 `PANEL_HOST_MISMATCH`。Enter 正常卸载。若 Adobe CLI 位于别处，给 studio-host.mjs 追加入口脚本的绝对路径。

```powershell
npm.cmd ci --ignore-scripts
$pair = node scripts/panel.mjs build studio region --project
$pair
node scripts/studio-host.mjs $pair
```

另一个控制台使用同一个配对名。新建和登记任选其一。inspect 只读指定的本地文件。先核对其哈希和可写层号，再登记。没有列出的旧层默认只读。新工程的空白基底也受保护。PSD 之外的任意路径不会通过 MCP 传给面板。

```powershell
$pair = '<pair>'
$id = node scripts/studio.mjs new $pair 1600 1000 144 transparent
# 或者 / or
node scripts/studio.mjs inspect .\practice.psd
$id = node scripts/studio.mjs import $pair .\practice.psd '<sha256>' 12 13
node scripts/studio.mjs status $pair $id
```

使用原配对和工程号启动 stdio，工作目录为仓库根目录。重启后重用原配对运行 studio-host.mjs 即可。保留完整的 runtime 配对目录、用户密钥与 UXP 安全存储。不要覆盖旧配对或把目录发给其他人。升级面板另建配对。旧配对的脚本不会自动更新。

```powershell
node apps/mcp/main.mjs --backend project --run $id --pair $pair --pixels region
```

已连接面板时，可临时用下列命令代替上面的 stdio 进程，检查本机 Codex 的工具、两份 Skill 的发现、绑定和只读局部预览，不发起模型回合或全局安装。

```powershell
node scripts/check-codex.mjs --backend project --run $id --pair $pair --region --skill
```

## 复测

退出单独启动的面板和 stdio 服务，保持 Photoshop 运行。用 `node scripts/check-studio.mjs $pair` 运行独立实机验收。它只创建自己的练习和分支，演练分组、换笔、跨进程查询、两次蒙版、原生图层、导出和历史分支。可选第二个参数指定 UXP CLI 脚本。常规 npm test 不操作 Photoshop。

## 一次编辑

1. 调用 ps_capabilities，记录 projectId、sessionId、revision。检查 available、writeEnabled 和 frozen。用这三个绑定字段调用 ps_inspect，按层号、父级、可写清单和绑定确认对象。
2. ps_plan 带绑定、新 requestId 和一个 edit。先检查 affected、regions 和 planes。ps_preview 读已存合成局部，带 planId 和从零开始的 plane 则读提案的单层原始像素，单独的 mask 操作返回灰度预览。每边至多 256，坐标为文档像素，右和下边界不含。规划只有一份，成功规划替换前一份，180 秒有效。
3. ps_apply 仅提交相同绑定、requestId 和 planId 一次。先锁定唯一修订，写到隔离副本，再在 PS 保存、关闭、重开，比较合成读回，最后独立解析分层结构和目标数据。只有 outcome=committed 才接受新 revision。为 4K 留足超时，建议 135 秒。undo=true 仅用于能产生可见差异的绘画操作，会实测撤销、重做和像素一致性。
4. ps_checkpoint 按 step 核对已存版本。ps_export 带新 exportId，输出已核验的 master.psd 和含 ICC 的 print.png。初始空白可用 edit.kind=checkpoint 单独落盘。位于 runtime 下对应配对的 project-工程号目录中，step-N 和 export-导出号各自独立。
5. 超时、断线或结果不明确时，重新读取能力并用 ps_job 和原 requestId 查询。禁止盲目重放。未知作业保留现场且冻结写入。对已确认的 step 使用 fork 创建独立分支，保留从初始到目标版本的配方和绑定。fork 需要该步的 source 哈希，耗用相应磁盘空间。

```powershell
node scripts/studio.mjs fork $pair $id 2 '<step-source-sha256>'
```

## 可用配方

以下是可以直接作为 edit 传入的示例。只接受工具 schema 内的字段。笔迹 ID 在同一工程内唯一。所有曲线横轴从 0 严格递增到 1。knots 每项按入柄、锚点、出柄排列，使用文档像素。

```json
{
  "kind": "paint", "group": "Study", "undo": true,
  "layers": [
    {"name": "Paper", "steps": [
      {"type":"wash","axis":"x","box":{"left":0,"top":0,"right":1600,"bottom":1000},
       "stops":[[0,33,42,74,255],[1,142,91,149,255]]}
    ]},
    {"name": "Line", "steps": [
      {"type":"ink","knots":[[[80,730],[80,730],[430,20]],[[860,880],[1490,240],[1490,240]]],
       "widths":[[0,1],[0.48,36],[1,2]],
       "ink":{"id":"arc","renderer":"ink-v1","seed":35,"hardness":0.6,"aspect":0.8,
       "spacing":1.25,"opacity":0.9,"flow":[[0,0.3],[1,0.65]],"grain":0.2,
       "colors":[[0,220,207,255],[1,255,190,167]]},
       "tip":{"angle":11,"wet":0.3,"scatter":0.15,"texture":[[201,181],[149,255]]}}
    ]}
  ]
}
```

| 操作 | 输入及限制 |
|---|---|
| paint / edit | 新增 1–12 层或给一个未绑定的可写像素层添加 1–48 步。支持矩形裁切、线性或径向色洗、擦除和剪贴。分块重放整条配方，写回目标层，并非稀疏增量写盘 |
| mask | 指定 id 和区域数组。矩形或椭圆，羽化、反选、添加、扣除、相交。替换普通蒙版时只在副本上重建，核对每个灰度值 |
| meta | 每次一项 rename、duplicate、visible、opacity 或 above。涉及剪贴关系的复制和排序拒绝。同一父级内排序，组仅允许受权的改名、显隐 |
| transform | 未绑定像素层按中心做 dx、dy、scale 和 degrees，最近邻重采样，结果不越界 |
| brush | 指定 stroke 和完整 brush（widths、原 ID 的 ink、可选 tip），从基底重放同层笔序。tip 还可指定 slope、pressure、speed 和 pickup，取色来自同层已有像素 |
| attach | 给未绑定的可写像素层 id 和 shadow 绑定新引导线 name，输入 knots、brush 和 origin（source 或 manual）。原始栅格作为基底，曲线按 1/16 像素登记 |
| sync | 输入引导线 name 和已登记手改副本的 ticket，确认后才更新。支持沿主轴单调的开放曲线，锚点连同手柄平移，累计各轴位移上限 160 px。投影按位移的 74% 跟随 |
| native | gradient 指定 name、两组 RGB colors 与可选整数 angle。shape 指定 name、单组 RGB colors 与可选矩形 box。smart 将可写且未绑定的独立像素层 id 转成嵌入式智能对象。blur 在智能对象 id 上增加 0.5–6 像素的高斯智能滤镜，半径精度 0.1 |

## 试笔、手改和观察

在本地对已绑定笔迹只改一项。可选 hardness、grain、opacity、aspect 或 spacing。命令在独立 trial 目录中保存带签名的来源修订、原始和候选笔刷、原因以及单层对照页，不提交。看过结果后重新规划并检查修订。

```powershell
node scripts/studio.mjs trial $pair $id arc hardness 0.27 '检查收笔边缘 / Inspect the stroke tip'
```

手改时复制最新 master.psd 到工作区，保留受管母版。用直接选择工具移动登记路径的锚点，保存工作副本。用 inspect 核对其新哈希，再用 stage 取得 ticket。同步会核对其余路径、图层、画布、分辨率和合成。若还有其他手改，保留两版并拒绝自动合并。

```powershell
node scripts/studio.mjs stage $pair $id .\edited.psd '<sha256>'
```

打开 [观察台](../scripts/studio-review.html)，选择本地参考图和阶段图，按需载入 JSON 配方。先调倍率，再按 Shift 拖动对齐参考。滚轮同步缩放，点击记录原色和对应点，记下局部后保存记录。重新选择同名图片，再读记录。记录含局部图和配方，按私人素材保管。观察台的同名提示不校验原图内容，不能用来确认工程修订。

公开版仅安装[工具调用](../skills/ps-workbench/SKILL.zh-CN.md)和[临摹拆层](../skills/ps-trace-layers/SKILL.zh-CN.md)。笔刷请按[接口说明](BRUSHES.md)在本机配置。

## 当前边界

RGB 8 位，指定 sRGB ICC，无画板，单边 64–4096，面积至多 12 Mi 像素，单份 PSD 至多 128 MiB。每笔路径长度至多 4096，纹理 2–64，单次像素传输至多 96 MiB。可写图层须明确登记。使用正常可见像素层，避开图层效果、锁定层、外链和复杂蒙版。无法还原未知笔序或自动追踪任意手绘变化。工程模式按修订提交，逐笔演示仍使用 Live。工程母版按版本完整保留。未确认的传输副本可能占用本机空间，排查前保留现场。
