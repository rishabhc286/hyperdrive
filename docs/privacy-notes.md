# Notes for the privacy policy: data stored on this PC (Batch 15)

Input for the privacy policy on the website (Batch 19). Facts as of Batch 15. They describe the app,
not a server, because HyperDrive has none (release model C, [ADR 0009](adr/0009-release-model-c-local-only.md)).
Wording for the final policy is still to be written.

## The file cache

- **What:** pieces (4 MiB chunks) of **Dropbox** files that were read through HyperDrive, so that
  reading them again doesn't download them again. **Google Drive file contents are never stored.**
- **Where:** on the user's own PC only, by default in `%LOCALAPPDATA%\HyperDrive\cache` (that is,
  `C:\Users\<name>\AppData\Local\HyperDrive\cache`), or in a `HyperDrive cache` folder inside a folder
  the user chose in Settings → Cache. Nothing is uploaded anywhere.
- **Encrypted:** every piece is encrypted with AES-256-GCM. The key is stored separately, in
  `%APPDATA%\HyperDrive\cache-keys`, protected by Windows (DPAPI) for the current Windows user.
  Other Windows users on the PC, and copies of the disk or of the cache folder alone, can't read it.
  Software running as the same Windows user can, just as it could read the files through the drive.
- **File names are not readable:** the cache uses random-looking names; no file name, folder name,
  email, account id or token is stored in the cache.
- **Size:** limited by the user (default 5 GB; 256 MB to 1 TB, or Off). HyperDrive also always keeps
  some free space on that drive (5 % of the drive, at least 2 GB and at most 10 GB).
- **How to clear it:**
  - Settings → Cache → **Clear cache** deletes all cached pieces at any time;
  - Settings → Cache → **Off** stops caching and deletes what is cached;
  - Accounts → **Disconnect** deletes that account's cached pieces;
  - Settings → **Remove all accounts from this PC** deletes all cached pieces and the key;
  - uninstalling will offer to delete local data (installer, Batch 17: not built yet).
- **Deletion note:** deleting a file doesn't overwrite the disk blocks it used. Because the pieces
  were encrypted, and "Remove all accounts" also deletes the key, leftover blocks can't be read.

## Other local data (for completeness)

| Data | Where | Protection | Removed by |
| --- | --- | --- | --- |
| Google Drive / Dropbox sign-in (refresh tokens) | `%APPDATA%\HyperDrive\accounts\` | Windows DPAPI | Disconnect (one account), Remove all accounts |
| Short-lived access tokens | Memory only | — | App exit, Disconnect |
| Account display name and email (shown in the app) | `%APPDATA%\HyperDrive\accounts\` | Windows DPAPI for the token; name/email as plain JSON in the user's profile | Disconnect, Remove all accounts |
| Local profile id (random, identifies nothing) | `%APPDATA%\HyperDrive\profile.json` | — | Replaced by Remove all accounts |
| Settings (drive letter, "turn on the drive at start", cache size and folder, streaming) | `%APPDATA%\HyperDrive\*.json` | Not personal | Uninstall (Batch 17) |
| Window size, position and maximized state; theme choice (Batch UI-2) | `%APPDATA%\HyperDrive\window-state.json`, `appearance.json` (the theme is also in the app window's own storage) | Not personal | Uninstall (Batch 17) |

HyperDrive sends file data and tokens only to Google and Dropbox themselves. There is no analytics
or crash reporting (as of Batch 15).
