# Changelog

[简体中文](CHANGELOG.md) · **English**

## 0.33.0 · File binding and tone adjustments · 2026-12-28

- Separate desktop metadata from the isolated working copy. Enable relative PNG/PSD import, switching and verified no-overwrite PSD publication with `--workspace`.
- Explain request UUIDs. Invalidate plans across switches and preserve the enrolled source name for new projects.
- Add native RGB curves and levels. Check saved settings after reopening the PSD, leave mask mode on the disposable copy, restore changed foreground and background colors and verify the original tool state.

## 0.32.0 · Automatic detection of Photoshop 2024 and 2027 · 2026-12-27

- Native mode detects one running instance of Photoshop 2024 (25.9.0) or 2027 (28.0.0) on Windows and checks the UXP connection, plugin data folder and receipts.
- Studio binds each pairing to its host version. Existing 2024 pairings remain usable. Chinese round brush profiles are version-specific. Refresh brush search results after switching.
- `node scripts/check-folio.mjs --native` now checks both brush previews, restoration and version consistency. See the [native setup](docs/BRUSHES.en.md) and [Studio pairing guide](docs/STUDIO.en.md).

## 0.31.2 · Local registration and delivery · 2026-12-26

- **Local registration.** Run `node scripts/folio.mjs enroll FILE` to compute the SHA-256 of a selected PNG or PSD and register a separate project. The result includes the project ID and verified source digest. Use `open FILE SHA256 [ATLAS]` for a previously confirmed digest or a partition map.
- **Delivery paths.** After checking the master and preview digests, `output ID EXPORT_ID` returns absolute paths in `paths.psd` and `paths.png`. The directory field `path` and relative paths in `files` remain available.
- **Compatibility.** Paths stay with the local operator. The Atelier backend still binds to a registered project ID. Regression tests cover filenames with Chinese characters and spaces, stale digests and modified exports.

See the [workflow guide](docs/WORKFLOW.en.md).

## 0.31.1 · First public source release · 2026-12-18

PS Atelier provides a local MCP server, a Photoshop UXP connection and tools for producing layered PSD files that artists can keep editing.

- **Projects and revisions.** Register source files by local hash and check proposed edits against the project, session and revision. Preview pixel differences, create checkpoints, branch from an earlier step and look up interrupted jobs.
- **Layer separation and repair.** Assign each visible pixel to one layer. Apply selections, masks, local warps, cloning and new paint in separate edits.
- **Export and verification.** Raster PSDs include a layer for manual edits. Check the exported composite and reopen a working copy in Photoshop.
- **Optional host features.** The operator explicitly enables the Studio panel, native edits and Photoshop brush tests. Set `PS_ATELIER_UXP_CLI` to point to an installed CLI entry script.
- **Two base skills.** Tool use and layer separation have separate guides. Users supply styles, techniques and brush presets.
- **Distribution.** The release contains text source files, tests, operational documentation, the MIT License and third-party notices. It excludes images, asset packs, generated HTML reports, paired plugins and models.

See the [README](README.en.md) for system requirements and current limits.
