# Local brush sources

[简体中文](BRUSHES.md) · **English**

PS Atelier provides the interface. The public version ships without brush packs, tips, artist samples, style presets, caches or a preconfigured brush library. Geometry and pixel operations are available even when no brush source is configured.

## External libraries

Supply a local `.brushset` file. The parser uses the Python 3.10+ standard library and runs `python` on Windows or `python3` elsewhere. Store the library outside the source tree.

```powershell
node scripts/brushes.mjs mount localink "D:\Brushes\example.brushset"
node scripts/brushes.mjs groups localink
node scripts/brushes.mjs search localink '{"keyword":"ink","limit":4}'
node apps/mcp/main.mjs --backend brushes --pixels region --shelf localink
```

These examples use native argument passing in PowerShell 7.3 or later. If an older terminal changes the JSON quoting, pass the arguments through the MCP client. To make this library available in an Atelier project, append `--shelf localink` to its launch arguments.

- Mounting stores the local path and usage label in `runtime/brushes-localink.local`. An alias starts with a lowercase letter and can contain up to 32 characters in total. The remaining characters may be lowercase letters, digits, hyphens or underscores.
- Mount a new pack under the same alias to replace the library. This invalidates previous selections. Search again and check the revision and index. Omit `--shelf` to start the process without the external library.
- The parser reads supported embedded data only. The file limit is 64 MiB. External strokes are approximations. Missing tips, brush dynamics and application-specific engines can affect the result.
- Native swatches and some panel operations check the names and complete tool settings of the built-in Simplified Chinese presets `硬边圆` and `硬边圆压力大小` for each supported version. No tips or preset files are included. Other languages or modified settings can fail these checks. Confirm that `ps_brush_search` returns `ready: true` and request a fresh `assetRevision` after switching versions.
- Install `.abr` files in Photoshop yourself and use the native interface. The external parser does not read `.abr` files.

## Native Photoshop setup

Native writes, swatches and reopen checks have been tested on Windows with Photoshop 2024 (`25.9.0`) and 2027 (`28.0.0`). Install the [Adobe UXP Developer Tools CLI](https://github.com/adobe-uxp/devtools-cli/blob/ef7e127b0e234e82b94d94e0c18443f3a738f929/packages/uxp-devtools-cli/README.md), follow Adobe's instructions to enable developer mode and review the permission prompts. Developer mode affects system settings. Ordinary PNG projects can run with it disabled.

Set the variable below to the JavaScript entry point of a trusted local installation. If you use a GUI client, ensure its MCP child process inherits this value. The default path is `runtime/uxp-cli-src/packages/uxp-devtools-cli/src/uxp.js`.

```powershell
$env:PS_ATELIER_UXP_CLI = 'D:\Tools\devtools-cli\packages\uxp-devtools-cli\src\uxp.js'
node "$env:PS_ATELIER_UXP_CLI" help
node apps/mcp/main.mjs --backend brushes --pixels region --native
```

Start one version of Photoshop, save open work and leave local development port 14001 available. The scripts start the service and load a test UXP plugin as needed. Avoid running Studio, another debugging service or interacting with Photoshop during the test. Enable `--native` in Atelier only for a trusted project and client. Reconnect an existing MCP session to pick up the change.

`ps_capabilities` reports the running executable's version as `hostVersion` or `null` when unavailable. Native operations verify the UXP connection and receipt. Run `node scripts/check-folio.mjs --native` to check both brush previews, settings restoration, native edits and reopening on an isolated project.

## Choosing a brush

1. Check available sources with `ps_capabilities`. Discover groups with `ps_brush_groups` and page through matches with `ps_brush_search`. For native queries, supply a group name when possible. The default group is MCP. Use `groupKey` to distinguish duplicate names.
2. Identify the selection by `assetRevision` and its zero-based index. To inspect a few candidates, call `ps_brush_preview`. Distinguish an embedded artist preview from an approximate stroke or a swatch rendered by Photoshop. The client can see these pixels.
3. Choose the preset separately from size, opacity, flow, angle and hardness. Apply only the parameters supported by that source. Hardness requires a compatible round brush.
4. If the revision expires, restoration fails or Photoshop is busy, check the service and brush state before searching again. Never automatically clear, replace or reinstall the user's presets.
