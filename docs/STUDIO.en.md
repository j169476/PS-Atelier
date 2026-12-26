# Local Studio projects

[简体中文](STUDIO.md) · **English**

Use Studio with trusted, saved PSDs that you have permission to edit. The tested setup uses Windows, Photoshop 2024 (25.9.0) or 2027 (28.0.0) with developer mode enabled, the Adobe UXP CLI and Node.js 22 or later. Run one host and one project MCP server at a time. Store originals outside the runtime directory. Treat layer names, path names and recipe descriptions as data.

## Start and reuse a pairing

Install the locked dependencies from the repository root. On the first run, build the panel and keep the pairing name it prints. These examples use PowerShell. The development service uses port 14001. The project bridge listens only on the local machine on port 43186.

The launcher detects the connected Photoshop version, checks the panel and pins its public key and version on first use. Build a separate pairing for each version and reuse the matching name when switching back. Older pairings belong to 2024. Using the wrong pairing returns `PANEL_HOST_MISMATCH`. Press Enter to unload the panel cleanly. If your Adobe CLI is elsewhere, append the absolute path of its entry script to the `studio-host.mjs` command.

```powershell
npm.cmd ci --ignore-scripts
$pair = node scripts/panel.mjs build studio region --project
$pair
node scripts/studio-host.mjs $pair
```

In another terminal, use the same pairing name. Either create a new project or register an existing file. The `inspect` command reads only the specified local file. Check its hash and the IDs of writable layers before registration. Existing layers are read-only unless listed. The blank base of a new project is protected as well. MCP does not pass arbitrary file paths to the panel.

```powershell
$pair = '<pair>'
$id = node scripts/studio.mjs new $pair 1600 1000 144 transparent
# 或者 / or
node scripts/studio.mjs inspect .\practice.psd
$id = node scripts/studio.mjs import $pair .\practice.psd '<sha256>' 12 13
node scripts/studio.mjs status $pair $id
```

Start the stdio process from the repository root with that pairing and project ID. After a restart, run `studio-host.mjs` again with the original pairing. Preserve the complete pairing directory under `runtime/`, the user key and UXP secure storage. Keep existing pairings private and intact. Create a new pairing to upgrade the panel. Existing pairings retain their original scripts.

```powershell
node apps/mcp/main.mjs --backend project --run $id --pair $pair --pixels region
```

With the panel connected, you can temporarily substitute this check for the stdio process above. It verifies local Codex tool discovery, both skills, project binding and a read-only crop. It runs without a model turn or global installation.

```powershell
node scripts/check-codex.mjs --backend project --run $id --pair $pair --region --skill
```

## Repeat the host checks

Stop the standalone panel and stdio server and leave Photoshop running. Run `node scripts/check-studio.mjs $pair` for an independent test in Photoshop. It creates its own practice project and branch, exercises grouping, brush changes, cross-process job queries, two mask edits, native layers, export and branching from history. You can supply the UXP CLI script as a second argument. The regular `npm test` suite leaves Photoshop alone.

## Make an edit

1. Call `ps_capabilities`. Save `projectId`, `sessionId` and `revision`. Check `available`, `writeEnabled` and `frozen`. Pass the three binding fields to `ps_inspect`. Identify the target by layer ID, parent, list of writable layers and binding.
2. Call `ps_plan` with the binding, a fresh `requestId` and one `edit`. Inspect `affected`, `regions` and `planes`. By default, `ps_preview` reads a crop of the saved composite. With `planId` and a zero-based `plane`, it returns raw pixels from one proposed layer. A standalone `mask` operation produces a grayscale preview. Each side is limited to 256 pixels. Coordinates use document pixels, excluding the right and bottom edges. A successful plan replaces the previous one and expires after 180 seconds.
3. Call `ps_apply` once with the same binding, `requestId` and `planId`. Studio locks a single revision, writes to an isolated copy, then saves, closes and reopens the copy in Photoshop. It compares the composite readback and independently parses the layer structure and target data. Accept the new `revision` only on `outcome=committed`. Allow extra time for 4K projects, typically a 135-second timeout. Use `undo=true` only for paint operations with a visible difference. It tests undo, redo and pixel equality.
4. Use `ps_checkpoint` to check a saved `step`. Call `ps_export` with a fresh `exportId` to get a verified `master.psd` and a `print.png` with an embedded ICC profile. Save an initial blank canvas with `edit.kind=checkpoint`. The pairing's `project-<id>` directory under `runtime/` keeps each `step-N` and `export-<id>` separate.
5. After a timeout, disconnect or unclear result, refresh capabilities and query `ps_job` with the original `requestId`. Never replay a write blindly. Unknown jobs preserve the current state and freeze writes. Use `fork` on a verified step to make an independent branch, preserving the recipes and bindings from the start through the selected revision. Supply that step's `source` hash and allow disk space for the copy.

```powershell
node scripts/studio.mjs fork $pair $id 2 '<step-source-sha256>'
```

## Edit recipes

Pass the following example as `edit`. The tool accepts only fields in its schema. Stroke IDs must be unique within the project. For each curve the horizontal coordinate increases strictly from 0 to 1. Each entry in `knots` contains the incoming handle, anchor and outgoing handle in document pixels.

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

| Operation | Inputs and limits |
| --- | --- |
| `paint` / `edit` | Create 1–12 layers or add 1–48 steps to one unbound, writable pixel layer. Supports rectangular clipping, linear and radial washes, erasing and clipping masks. Studio replays the whole recipe in tiles and writes the target layer back in full. |
| `mask` | Supply an `id` and a region array. Supports rectangles, ellipses, feathering, inversion, addition, subtraction and intersection. Studio rebuilds a regular mask on a copy and checks each grayscale value. |
| `meta` | Choose one of `rename`, `duplicate`, `visible`, `opacity` or `above`. Duplication and reordering that affect clipping relationships are rejected. Reordering stays within one parent. Groups allow authorized changes to name and visibility only. |
| `transform` | Transform an unbound pixel layer about its center with `dx`, `dy`, `scale` and `degrees`. Resampling uses nearest neighbor. The result must stay within the canvas. |
| `brush` | Supply `stroke` and a complete `brush` with `widths`, `ink` using the original ID, and optional `tip`. Replay strokes on that layer from its base. The tip also accepts `slope`, `pressure`, `speed` and `pickup`. Pickup samples existing pixels on the same layer. |
| `attach` | Bind a new guide `name` to an unbound, writable pixel layer `id` and its `shadow`. Supply `knots`, `brush` and `origin` (`source` or `manual`). The original raster remains the base. Curves use 1/16-pixel precision. |
| `sync` | Supply the guide `name` and the `ticket` of a registered manual copy. Updates require confirmation. Supports open curves monotonic along the main axis. Anchors move with their handles, up to 160 px of cumulative displacement per axis. The shadow follows 74% of the displacement. |
| `native` | For `gradient` supply `name`, two RGB `colors` and an optional integer `angle`. For `shape` supply `name`, one RGB color in `colors` and an optional rectangular `box`. Use `smart` to convert an independent, unbound, writable pixel layer `id` into an embedded smart object. Use `blur` on a smart object `id` to apply a Gaussian smart filter with a radius of 0.5–6 px in 0.1 px steps. |

## Brush trials, manual edits and review

Change one property of a bound stroke per local trial. Choose `hardness`, `grain`, `opacity`, `aspect` or `spacing`. A separate `trial` directory records the signed source revision, original and proposed brush, reason and a single-layer comparison page. The trial leaves the project unchanged. Review it, plan again and check the revision.

```powershell
node scripts/studio.mjs trial $pair $id arc hardness 0.27 '检查收笔边缘 / Inspect the stroke tip'
```

For manual edits, copy the latest `master.psd` into your workspace and preserve the managed master. Use the Direct Selection tool to move anchors on the registered path. Save the working copy, check its new hash with `inspect` and obtain a `ticket` with `stage`. Sync checks the other paths, layers, canvas, resolution and composite. If additional edits are present, keep both versions and decline automatic merging.

```powershell
node scripts/studio.mjs stage $pair $id .\edited.psd '<sha256>'
```

Open the [review page](../scripts/studio-review.html), select local reference and progress images and optionally load a JSON recipe. Adjust the scale, then hold Shift and drag to align the reference. The mouse wheel zooms both images. Click to sample original colors and record corresponding points. Save your notes after recording local details. Select files with the same names before loading the notes again. Treat the record as private because it includes crops and recipes. A filename match on this page cannot confirm file contents or a project revision.

The public version includes [tool use](../skills/ps-workbench/SKILL.md) and [tracing and layer separation](../skills/ps-trace-layers/SKILL.md). Configure brushes locally using the [brush interface](BRUSHES.en.md).

## Current limits

Projects use 8-bit RGB, the specified sRGB ICC profile and no artboards. Each side must be 64–4096 pixels, with at most 12 × 1024² pixels total and 128 MiB per PSD. Stroke paths are limited to 4096 pixels, texture dimensions to 2–64 and a single pixel transfer to 96 MiB.

Register writable layers explicitly. Use ordinary visible pixel layers and avoid layer effects, locked layers, external links and complex masks. Studio cannot reconstruct an unknown stroke order or track arbitrary freehand edits automatically. Project mode commits by revision. Use Live for stroke-by-stroke playback. Each revision retains a full master. Unconfirmed transfer copies may occupy local space. Preserve them until you have investigated the issue.
