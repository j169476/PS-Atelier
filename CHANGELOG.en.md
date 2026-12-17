# Changelog

[简体中文](CHANGELOG.md) · **English**

## 0.31.1 · First public source release · 2026-12-18

PS Atelier provides a local MCP server, a Photoshop UXP connection and tools for producing layered PSD files that artists can keep editing.

- **Projects and revisions.** Register source files by local hash and check proposed edits against the project, session and revision. Preview pixel differences, create checkpoints, branch from an earlier step and look up interrupted jobs.
- **Layer separation and repair.** Assign each visible pixel to one layer. Apply selections, masks, local warps, cloning and new paint in separate edits.
- **Export and verification.** Raster PSDs include a layer for manual edits. Check the exported composite and reopen a working copy in Photoshop.
- **Optional host features.** The operator explicitly enables the Studio panel, native edits and Photoshop brush tests. Set `PS_ATELIER_UXP_CLI` to point to an installed CLI entry script.
- **Two base skills.** Tool use and layer separation have separate guides. Users supply styles, techniques and brush presets.
- **Distribution.** The release contains text source files, tests, operational documentation, the MIT License and third-party notices. It excludes images, asset packs, generated HTML reports, paired plugins and models.

See the [README](README.en.md) for system requirements and current limits.
