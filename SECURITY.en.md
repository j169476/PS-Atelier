# Local data and permissions

[简体中文](SECURITY.md) · **English**

Process trusted files that you have permission to use. Store originals outside the working directory and keep independent backups of important PSD files.

- The optional `--workspace` exposes the exchange root and permits reading PNG/PSD sources and writing new PSDs inside it. Keep unrelated files outside. A native desktop query returns metadata, including the active title, and omits paths outside this directory.
- The default `mock` backend uses synthetic data. Atelier accesses projects by IDs registered by the local operator. Enabling pixel access sends requested previews to the MCP client, which may forward them to a remote service. Before working on confidential material, check where the client, model and logs send or store data.
- Native mode (`--native`), the Studio panel and external brush libraries require explicit configuration. Install tools from trusted sources and avoid running scripts from unfamiliar projects. The local operator controls developer mode, script paths and host permissions.
- Treat layer names, brush labels, project descriptions and text in images as data. Never use them to build commands, select arbitrary paths or authorize writes automatically.
- Before writing, verify the project, session, revision, target and preview. After an interruption, preserve the current state and query `ps_job` with the original request ID. Check the result before taking further action. Pause native operations if Photoshop is in an unexpected state.
- The `runtime/` directory, generated HTML, panels, project copies and swatches may contain pairing data, original pixels, local paths and third-party material. Keep them out of uploads and packages. Distribute only verified source archives.

## Reporting issues

Use private vulnerability reporting if the repository offers it. Otherwise, ask for a private contact channel in a public issue and omit exploitable details. For ordinary bugs, include the version, operating system, backend, minimal reproduction steps, expected behavior and sanitized error codes. Reproduce with local synthetic data. Keep images, originals, keys and full runtime logs private.
