# 维护者发布检查

**简体中文** · [English](RELEASING.en.md)

使用独立的公开源码库。不要将含有素材、配对记录或私人扩展的其他仓库作为发布源，也不要从其历史合并分支。

1. 检查 `git remote -v`、所有待推送提交、分支和标签。确认作者使用公开身份，历史中没有私人材料。GitHub 会为标签额外生成完整源码档案。
2. 核对版本、[更新记录](../CHANGELOG.md)、[许可清单](../THIRD_PARTY_NOTICES.md) 和锁文件。检查扩展目录及配置，保留两份基础 Skill。
3. 在干净环境运行以下检查。可选宿主操作只使用本机授权的合成数据。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run check:folio
npm.cmd run check:skill -- --metadata
npm.cmd run check:skill -- --region
```

4. 提交后运行 `npm.cmd run release`。脚本要求工作区干净，检查 HEAD 的目录、文件类型、文本编码、常见内嵌媒体与密钥特征。脚本检查当前快照，整个公开历史仍需单独审阅。
5. 在输出目录运行 `Get-FileHash -Algorithm SHA256 .\PS-Atelier-<版本>.zip`，与同目录的 `SHA256SUMS.txt` 比对。解压到新目录，核对文件清单，并重复安装与离线复测。生成的预览、配对和测试文件全部留在本机。
6. 只推送审核过的提交及其版本标签。Release 附件只选源码 ZIP 和校验文件。核对公开可见性、标签目标、附件摘要和匿名下载结果。

发布脚本不会主动访问 GitHub。它不处理签名插件、安装程序或 npm 发布。
