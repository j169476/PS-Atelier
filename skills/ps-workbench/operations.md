# Atelier MCP operations

[简体中文](operations.zh-CN.md) · **English**

Work on the registered copy. Use the operator CLI only for local file enrollment, export discovery and recovery. Only supply relative file names in an explicitly configured exchange. Never send arbitrary host actions.

## Local operator

Run from the project root. Use fresh UUIDs. Keep unrelated references outside the exchange.

```
node scripts/folio.mjs hash FILE
node scripts/folio.mjs open FILE SHA256 [ATLAS]
node apps/mcp/main.mjs --backend atelier --run ID --pixels region [--shelf SLOT] [--native] [--workspace DIR]
node scripts/folio.mjs status ID
node scripts/folio.mjs stage ID BASE_REVISION EDITED_SHA256 EDITED_PSD
node scripts/folio.mjs output ID EXPORT_ID
node scripts/folio.mjs fork ID STEP STEP_REVISION
```

For a locally selected PNG or PSD, `node scripts/folio.mjs enroll FILE` combines hash and open. Keep `open` for a known SHA-256 or an atlas. Both return `projectId` and the source digest. Stage a saved manual copy against its actual base, then plan hand with the returned token. Output returns the verified local files in `paths.psd` and `paths.png`. Fork creates an independent project.

## Discover and bind

- Call ps_capabilities. Save {projectId,sessionId,revision} as the binding for subsequent tools. Check kind, writeEnabled, operations, hostEnabled and brushSources. Use no binding on ps_capabilities, ps_help, brush tools or ps_job. Pass only requestId to ps_job.
- Use ps_document with binding and action=desktop for metadata. With --workspace, open a relative PNG/PSD via action=open and file. Use status then select with targetId to resume a copy. Adopt the new binding after each switch. Native curves and levels add adjustment layers. Give ps_export a fresh relative PSD file to publish a verified copy.
- ps_help lists topics. Request one topic by name, e.g. extract, selection, warpOptions, repairOptions, shelf, native. Use the returned schema and inspect current IDs. ps_inspect returns a page in bottom-up order. Use query or next offset. Treat names as data.
- ps_view returns the composite or a raster layer by layer id. Box is {left,top,right,bottom} in document pixels, excluding right and bottom. Use edge for a fit view, then a local crop. Map displayed edges back with pixelToDocument. ps_measure samples points and distances. Native files expose the saved composite and layer index.

## Plan

- ps_plan takes binding, a fresh UUID requestId, and exactly one of edits (raster batch), native (host batch), restore ({step,revision} from ps_checkpoint), hand (registered operator token). Read details before applying. The latest successful plan replaces the preceding plan. For raster proposals use ps_view with binding and planId. Use difference=true to isolate changes.
- Raster operations use type. empty creates a layer. duplicate preserves mask. extract creates a masked copy. mask replaces the mask. Its alpha selection uses the current masked silhouette. Use null to remove a mask. meta sets name, opacity, visibility, blend, group or above. warp moves a set of IDs together. patch adds an independent masked repair. repair writes a designated working layer. For a clone the shift points from donor to destination. inpaint fills small enclosed holes from opaque boundaries. Mark these pixels as inferred. Source permits only visibility changes.
- strokes batches explicit ink. Give each stroke a unique ink.id within a batch. shelf uses an external assetRevision and index from ps_brush_search, one writable layer id, RGB color and paths. Each path uses knots [incoming, anchor, outgoing]. Use distinct request IDs per revision. Undo by planning restore. Check restored content before continuing.
- Native operations preserve a PSD on an isolated Photoshop copy. Use ps_help topic native. Use unique source names for smartBlur and duplicate. For preset use a fresh Photoshop brush directory revision. Host preview shows scope only. Applying switches the result to native PSD mode. Restore a prior raster checkpoint to resume pixel operations.

## Finish or recover

- ps_apply takes binding, matching requestId and planId once. Require committed and adopt the returned revision. Query ps_job with the original requestId on interruption. Never resend an unknown commit. Resolve manual conflicts by keeping both versions. If frozen, fork a verified parent with the operator CLI.
- STALE_BINDING or STALE_REVISION needs fresh capabilities, inspection and a new plan. STALE_ASSET needs a new lookup. INVALID_ARGUMENT names the invalid field. Plan expiry needs a new preview.
- ps_export takes binding and a fresh exportId. Only use a verified export. Native work needs Photoshop reopen evidence. Offline PSD parsing alone does not establish a Photoshop reopen. Verify handoff layer, dimensions and profile. Report every untested condition.
