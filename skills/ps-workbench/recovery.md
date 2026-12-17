[简体中文](recovery.zh-CN.md) · **English**

Refresh `ps_capabilities`. Use current projectId/sessionId.

- After paint timeout or freeze, query `ps_job` status with the original requestId (see transport.unresolved). Cancel only on request. Poll while running/cancelling. If unknown, reconcile the exact active work.
- Check outcome even on success. Never retry uncertain writes under another ID or backend. Stop if unresolved or frozen.
- After changes or expiry, rebind via `ps_inspect`. Protect manual edits. Resolve conflicts before replanning.
- After interrupted save, `ps_checkpoint` list by workKey and verify the original checkpointId. Restore a verified version to a fresh restoreKey. Keep open edits safe. Opening via `ps_document` is separate.
