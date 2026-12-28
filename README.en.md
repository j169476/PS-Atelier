# PS Atelier

[简体中文](README.md) · **English**

**PS Atelier connects Codex to Adobe Photoshop over MCP.** Codex calls a local server over standard input and output (stdio). The server uses UXP to inspect Photoshop documents, edit layers and paint strokes. Developers can combine these tools into their own skills and workflows.

You can also work offline on PNG projects, export layered PSD files and test the MCP connection with synthetic data.

## MCP tools

The table covers all backends. The active backend, launch options and project permissions determine which tools are available and what they can read or change.

| Capability | Tools | What they do |
| --- | --- | --- |
| Working copies | `ps_document` · `ps_export` | In atelier, inspect desktop metadata explicitly with `--native`. Add `--workspace DIR` for relative PNG/PSD imports, switching and verified fresh PSD exports. |
| Discovery | `ps_capabilities` · `ps_help` | List operations, permissions and parameter definitions. |
| Documents and layers | `ps_document` · `ps_inspect` | Manage working copies and inspect documents, layers and groups. |
| Preview and measurement | `ps_view` · `ps_preview` · `ps_measure` | View composites, individual layers and crops. Sample colors and measure distances. |
| Editing and painting | `ps_plan` · `ps_apply` | Plan and apply layer edits, selections, masks, warps, local repairs and strokes. |
| Brush search | `ps_assets` · `ps_brush_groups` · `ps_brush_search` | Check preset availability and find brushes by group or keyword. |
| Swatches and strokes | `ps_brush_preview` · `ps_brush_plan` | Preview swatches and plan strokes with external tips in Studio. |
| Jobs and revisions | `ps_job` · `ps_checkpoint` | Check job status and manage recoverable revisions. |
| Verification and export | `ps_verify` · `ps_export` | Compare revisions and export PSD or PNG files. |

## Base skills

- [ps-workbench](skills/ps-workbench/SKILL.md) guides Codex through tool discovery, edit scope, verification and recovery.
- [ps-trace-layers](skills/ps-trace-layers/SKILL.md) covers tracing a flat image, assigning pixels to layers, fixing local defects and checking the composite against the source.

## Extension points

| Area | Code and documentation |
| --- | --- |
| Custom skills | The [base skills](skills/) illustrate the directory layout and tool calls. |
| Brush sources | The [brush interface](docs/BRUSHES.en.md) supports presets installed in Photoshop and local `.brushset` libraries. |
| Techniques, styles and rendering presets | The [selector](scripts/select-style.mjs) and [matching rules](core/skill-router.mjs) filter extensions by task, version and renderer. The public catalogs start empty. |
| MCP tools and backends | The [entry point](apps/mcp/main.mjs) selects a backend. The [MCP server](apps/mcp/server.mjs) lists and calls tools. [Adapters](adapters/) connect to the [Photoshop UXP panel](apps/uxp/) or [local processing code](core/). |

The repository includes the two base skills above. Images, sample PSDs, brush packs and models are excluded.

## Developer resources

PS Atelier requires Node.js 22 or later. Native mode detects Photoshop 2024 (`25.9.0`) or 2027 (`28.0.0`) running on Windows. Start one version at a time and check `hostVersion` in `ps_capabilities`. The MCP server runs locally. Your client may send previews and tool results to the model.

[Setup and verification](docs/WORKFLOW.en.md#quick-start) · [Studio panel](docs/STUDIO.en.md) · [Tool parameters](skills/ps-workbench/operations.md) · [Region algorithms](docs/REGION.en.md) · [Limits](docs/WORKFLOW.en.md#limits) · [Local data and security](SECURITY.en.md) · [Changelog](CHANGELOG.en.md)

The project's own code, documentation and base skills use the [MIT License](LICENSE). Dependencies and external tools retain their [upstream licenses](THIRD_PARTY_NOTICES.en.md).
