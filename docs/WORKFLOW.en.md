# Setup and verification

[简体中文](WORKFLOW.md) · **English**

## Choose a backend

| Task | Backend | Local requirements |
| --- | --- | --- |
| Test MCP connectivity and permissions | `mock` | Node.js. Uses synthetic data with pixel access off by default. |
| Separate PNG layers, mask, warp, repair and export | `atelier` | Node.js. Runs offline without Photoshop. |
| Read a saved PSD or edit a copy with its native structure intact | `atelier`, adding `--native` for native edits | Native operations require Windows, Photoshop 2024 (25.9.0) or 2027 (28.0.0), and the Adobe UXP CLI. |
| Browse and try your own brushes | `brushes` or a project's `--shelf` option | Python 3.10+ for external libraries, Photoshop for native presets. |
| Revise a project through the paired panel | `project` | [Studio pairing and recovery](STUDIO.en.md) |

## Quick start

Install Node.js 22 or later and npm. The commands below use PowerShell. If you download and extract a [release source archive](https://github.com/j169476/PS-Atelier/releases/latest), open its root directory and start at the dependency installation command.

```powershell
git clone https://github.com/j169476/PS-Atelier.git
Set-Location PS-Atelier
npm.cmd ci --ignore-scripts
npm.cmd run check:folio
```

The last command starts the actual stdio server with locally generated data and exercises local repairs, selections, warping, 1,000 strokes, export and reconnection. Look for `M27 passed` to confirm the offline check. Its test files stay in `runtime/`. Run the regular suite with `npm.cmd test`. The full suite also requires Python 3.10+ and permission to create file links.

### Register a PNG

Choose a local 8-bit PNG that you have permission to use. Keep the original. Registration creates a separate project.

```powershell
$file = (Resolve-Path -LiteralPath '.\input.png').Path
$project = node scripts/folio.mjs enroll "$file" | ConvertFrom-Json
$project.projectId
$project.source
node scripts/folio.mjs status $project.projectId
```

The local operator command `enroll` computes the SHA-256 of the selected PNG or PSD, verifies it during registration and returns the digest in `source`. Each run creates a new project. To require a previously confirmed digest or supply a partition map, use `node scripts/folio.mjs open FILE SHA256 [ATLAS]`. Connect MCP with the project ID and keep file paths local.

### Connect an MCP client

Use the repository root as the working directory. Replace the path and project ID below with your local values. The client manages the process. Running the same command manually leaves it waiting for standard input. This example uses the [Codex MCP](https://developers.openai.com/codex/mcp/) TOML format.

```toml
[mcp_servers.ps_atelier]
command = "node"
cwd = "D:/Tools/PS-Atelier"
args = ["apps/mcp/main.mjs", "--backend", "atelier", "--run", "YOUR_PROJECT_ID", "--pixels", "region"]
```

For the first connection, try a read-only request.

> Call ps_capabilities and ps_inspect. Report the project type, writable layers and current revision. Inspect a crop and list areas worth preserving. Leave the project unchanged.

`--pixels region` allows pixel reads, including scaled views of the entire canvas. Atelier can write to registered projects. For an isolated connection test, use `node apps/mcp/main.mjs --backend mock --pixels none`. The service runs locally, but the MCP client may forward tool results and previews to the model. Choose a client and model permitted for your assets.

### Install the base skills

For [Codex Skills](https://developers.openai.com/codex/skills/), copy the complete [ps-workbench](../skills/ps-workbench/) and [ps-trace-layers](../skills/ps-trace-layers/) directories into `.agents/skills/` in your workspace. Compare versions before replacing existing directories. Install the skills and configure the MCP server separately. With the Codex CLI installed, you can check discovery and tool calls in a temporary environment.

```powershell
npm.cmd run check:skill -- --metadata
npm.cmd run check:skill -- --region
```

## Working on a different file

For the atelier backend, the operator can add `--workspace` and an existing absolute directory to the server arguments. Only enable this for a trusted local exchange directory. Without it, register a source with `node scripts/folio.mjs enroll FILE` and restart using the returned ID.

1. Call `ps_capabilities`. Compare `isolated.sourceName`, digest, dimensions and `projectId`. Older copies may have an unknown source name. The initial copy has no session-relative file path. `desktop.hostDetected` checks the executable. With `--native`, explicitly request `ps_document` with `action="desktop"` for a timestamped read of the active document ID, name, dimensions, dirty state and file within the workspace. The desktop is never the edit target.
2. Include the current `projectId`, `sessionId` and `revision` with each document action. Use `action="open", file="art/source.png"` or a saved RGB/8 PSD, optionally pinned by a SHA-256 `sha`. This registers an isolated copy of the disk file, excluding unsaved changes. Use forward slashes and existing folders. No links, hidden components or traversal. Call `status` for this session’s copies, then `select` with `targetId` to resume one. After either switch adopt the returned binding. Previous plans expire. The limit is 128 copies including the initial copy.
3. Use a fresh UUID for `ps_plan.requestId`. A native batch can add editable RGB composite adjustment layers, for example `[{"type":"curves","name":"Tone","points":[[0,0],[96,111],[255,255]]},{"type":"levels","name":"Range","input":[10,245],"gamma":0.97,"output":[0,255]}]`. Curves take 2–16 byte pairs with increasing input. Levels use increasing byte ranges and gamma from 0.10 to 9.99 in hundredths. Check the scope, apply once, and require reopen evidence.
4. Call `ps_export` with the latest binding, a fresh UUID `exportId` and optionally `file="art/output.psd"`. Check `published` for the decoded dimensions, layer count and digest. Existing files are protected. On unconfirmed output check disk before retrying. Opening that file again checks the saved PSD independently. Photoshop reopen evidence comes from the native edit.

## Limits

- A flat image records visible pixels. Reconstruct hidden areas on separate layers so that inferred details remain distinguishable from the source.
- PNG projects allow up to 8192 pixels per side, 12 × 1024² pixels in total and 80 MiB per input. Native PSD reading supports 8-bit RGB PSD v1 files up to 32 × 1024² pixels and 768 MiB. Individual operations have additional limits.
- On Windows, native mode detects a single running Photoshop instance and checks its version again via UXP when executing a request. `ps_capabilities` reports `hostVersion` and `supportedHostVersions`. Native operations stop if the host is unverified, ambiguous, or outside the two tested versions `25.9.0` and `28.0.0`. Round-trip compatibility with other versions, PSB, 16-bit images, complex smart objects and arbitrary layer effects remains unverified.
- Keep `runtime/` private. It may contain originals, PSDs, previews, project history and pairing material. Avoid committing, sharing or directly modifying it. See [Local data and permissions](../SECURITY.en.md).

## Layer separation example

Run these commands from the repository root. This example registers its own project with a partition plan, so you can skip the earlier PNG registration step. Use only files you have permission to process.

### 1. Assign pixels to layers

Choose an 8-bit PNG at least 128 pixels wide and high. Hash the source, then prepare the partition plan. The PowerShell below saves JSON as UTF-8 without a byte order mark and uses a new local directory on each run.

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

Open the generated `review.html` in a local browser to inspect pixel assignments. The file contains source pixels and must stay local. Use this project ID in the [MCP configuration](#connect-an-mcp-client).

`parts` runs from bottom to top. The topmost selection covering at least half of a pixel owns it. The `base` receives the rest. Each pixel has exactly one owner. Empty partitions are rejected. Keep layers in each group contiguous. If the source changes, recompute its hash and check the regions again before using the plan.

### 2. Review and apply over MCP

1. Call `ps_capabilities` and keep `projectId`, `sessionId` and `revision`. Confirm that `kind` is `raster` and `operations` includes `partition`. Check the layers with `ps_inspect`.
2. Call `ps_plan` with those binding fields, a fresh UUID for `requestId` and `edits: [{"type":"partition"}]`. A full partition should be the first operation in the registered project. It hides the source layer and creates complementary layer masks.
3. Call `ps_view` with the same binding and `planId`, then inspect changes with `difference=true`. The partitioned composite should match the registered source. Inspect edges, holes and overlaps separately to catch colors assigned to the wrong layer.
4. After checking the scope, call `ps_apply` once with the binding and the same `requestId` and `planId`. Adopt the new revision only after `committed`. If the outcome is unclear, query `ps_job` with the original `requestId`.
5. For repairs, ask `ps_help` about operations such as `patch`, `repair` and `warp`. Keep new paint independently visible and check the changed area against the plan. Separate visible pixels and reconstruct hidden areas in two distinct commits.
6. Call `ps_export` with a fresh UUID for `exportId` and check `verified`. Use `ps_checkpoint` in the same project to inspect recorded revisions.

Locate the export locally. Replace the placeholder with the actual export ID.

```powershell
$export = node scripts/folio.mjs output $job.projectId 'EXPORT_UUID' | ConvertFrom-Json
$export.paths.psd
$export.paths.png
```

`output` checks the digests of `master.psd` and `print.png` before returning both absolute paths. `$export.path` still gives the export directory. The raster PSD opens with the top layer, `Hand paint · 手修`, selected. Preserve the master and save a working copy for manual edits. You can paint on that layer directly without merging groups.

### 3. Check a copy in Photoshop

Offline export reads back the PSD data. To open a copy in Photoshop, follow the [native setup instructions](BRUSHES.en.md#native-photoshop-setup) and run the following command.

```powershell
node scripts/check-delivery.mjs $export.paths.psd $export.paths.png
```

This command checks the layers, active layer, composite and host restoration for raster files exported by this project. If the canvas is large enough, it also makes a test stroke on a disposable copy. Other PSDs may have a different layer structure.

### 4. Incorporate manual edits or create a branch

- Register a manually edited copy against its actual base revision. Run `node scripts/folio.mjs hash EDITED_PSD` followed by `node scripts/folio.mjs stage PROJECT_ID BASE_REVISION EDITED_SHA256 EDITED_PSD`. Pass the returned token as `hand` to `ps_plan`. Inspect the scope before applying.
- To keep two alternatives, run `node scripts/folio.mjs fork PROJECT_ID STEP STEP_REVISION`. Start a separate process with the new ID.
- For an existing PSD, give `folio.mjs open` its path and hash and omit the partition plan. Native mode preserves the existing file structure. Available operations depend on Photoshop and the layer types. Never overwrite the original with a flattened conversion.

See [Atelier operations](../skills/ps-workbench/operations.md) and [Region algorithms](REGION.en.md) for details.
