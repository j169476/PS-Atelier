# Release checklist for maintainers

[简体中文](RELEASING.md) · **English**

Use the dedicated public source repository. Keep repositories containing assets, pairing records or private extensions out of the release history, including merged branches.

1. Check `git remote -v`, every outgoing commit, branches and tags. Verify the public author identity and check the history for private material. GitHub also generates source archives for the full tree at the tag.
2. Review the version, [changelog](../CHANGELOG.en.md), [license inventory](../THIRD_PARTY_NOTICES.en.md) and lockfile. Check extension directories and configuration. Include only the two base skills.
3. Run the following checks in a clean environment. For optional host tests, use only authorized synthetic data on the local machine.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run check:folio
npm.cmd run check:skill -- --metadata
npm.cmd run check:skill -- --region
```

4. After committing, run `npm.cmd run release`. The script requires a clean working tree. It checks the tree at HEAD for allowed paths, file types, text encoding and common patterns for embedded media and secrets. Review the rest of the public history separately.
5. In the output directory, run `Get-FileHash -Algorithm SHA256 .\PS-Atelier-<version>.zip` and compare the result with `SHA256SUMS.txt` in the same directory. Extract into a fresh directory, verify the inventory, repeat installation and run the offline checks. Keep previews, pairing data and test output local.
6. Push only reviewed commits and their version tags. Attach only the source ZIP and checksum file to the release. Verify public visibility, the tag target, asset digests and anonymous downloads.

The release script runs locally without contacting GitHub. Signed plugins, installers and npm publishing are outside its scope.
