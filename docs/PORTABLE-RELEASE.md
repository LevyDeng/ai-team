# Windows portable releases

Build on Windows x64 from the commit you intend to release. Set the same, higher version in `desktop/package.json` and `desktop/package-lock.json` and commit it before building.

```powershell
Set-Location desktop
npm ci
npm run pack:windows
```

The pack command uses the committed tree at `HEAD` and writes the full `ai-team-<version>-win-x64.zip` and application-only `ai-team-<version>-win-x64-app-<runtime-sha256>.zip` to `.runtime/release`. Upload both before marking the release as latest. The full name works with both current and older Windows updaters. Do not add a platform-neutral duplicate or rename the archives. The built-in updater verifies GitHub's asset size and SHA-256 digest.

Windows release ZIPs do not run on macOS. For macOS, maintain installation, in-app update, and older-ZIP migration instructions in [README](../README.md#快速上手) instead of repeating them in every GitHub release. Do not upload a standalone `source-git-connect.cjs` asset to releases (`v0.1.10+` source archives migrate in-app automatically). In routine release notes, keep only a brief one-line note pointing macOS users to in-app Update Center and [README](../README.md#快速上手) (and reminding them not to download the Windows ZIP), unless the release changes macOS installation or update behavior.

The small ZIP carries a complete snapshot of application files, not a patch tied to one source version. A compatible installed updater can skip versions if the published Electron and dependency files match its installation. The updater validates the installed bytes and copies verified dependencies locally into the staged application before handing off to the existing installer. Missing manifests, changed runtime bytes, or failed small-package preparation fall back to the full ZIP. Existing updaters without small-package support take the full ZIP once; their next compatible update can take the small ZIP. Test both a skipped-version upgrade and an interrupted or failed startup on disposable portable copies.

Users extract the ZIP and run `ai-team.exe`. Releases with the updater can install subsequent releases from Settings → Update Center. The updater retains the existing portable directory, including `resources/app/.runtime` and `resources/app/.env`, so paths stored in chat history still resolve. It saves the workspace database before validating the new app's startup. A failed startup restores the old program and database.

For a first upgrade from a ZIP without the updater, close the app, back up the existing folder, and extract the new ZIP. To keep existing absolute paths, overlay the contents of the new versioned folder onto the original portable folder and keep `resources/app/.runtime` and `resources/app/.env` there.

If the update is interrupted and neither version starts, run `Recover update.cmd` inside the active job folder under `.ai-team-update` in the portable directory.
