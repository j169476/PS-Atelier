# 恢复与中断处理

**简体中文** · [English](recovery.md)

刷新 `ps_capabilities`，使用当前的 `projectId` 和 `sessionId`。

- 绘制超时或冻结后，以原 `requestId` 查询 `ps_job` 的 `status`，参见 `transport.unresolved`。只按用户要求取消。在 `running` 或 `cancelling` 状态下继续轮询。遇到 `unknown` 时，先核对对应的活动工作副本。
- 即使请求成功也要检查 `outcome`。结果不明的写入不可更换 ID 或后端重试。问题未解决或写入仍冻结时停止。
- 状态改变或过期后，通过 `ps_inspect` 重新绑定。保护手动修改，解决冲突后再规划。
- 保存中断后，按 `workKey` 用 `ps_checkpoint` 列出检查点，核验原 `checkpointId`。以新的 `restoreKey` 恢复已验证版本。保护打开文档中的修改。打开已恢复副本需要另行调用 `ps_document`。
