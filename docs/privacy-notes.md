# Notes for the privacy policy: data stored on this PC (Batch 15, log added in Batch 17)

Input for the privacy policy on the website (Batch 21). Facts as of Batch 20. They describe the app,
not a server, because HyperDrive has none (release model C, [ADR 0009](adr/0009-release-model-c-local-only.md)).
The policy itself is [website/privacy.html](../website/privacy.html); keep the two in step.

## The file cache

- **What:** pieces (up to 4 MiB each) of **Google Drive and Dropbox** files that were read through HyperDrive, so
  that reading them again doesn't download them again (Google Drive since Batch 25, ADR 0015).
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
  - uninstalling asks whether to delete the cache (default yes).
- **Deletion note:** deleting a file doesn't overwrite the disk blocks it used. Because the pieces
  were encrypted, and "Remove all accounts" also deletes the key, leftover blocks can't be read.

## The log (Batch 17, [ADR 0013](adr/0013-local-diagnostics-log.md))

- **What:** what HyperDrive did and what went wrong, for troubleshooting: times, states, error codes,
  sizes and timings, the app/Windows versions and which providers are connected (Google Drive /
  Dropbox, never the account's email or name).
- **Not in it:** tokens, sign-in codes, verifiers, keys, file contents, email addresses, account names,
  file or folder names, and the Windows user name. Every line is filtered before it is written, and
  again when it is copied for support. The filter removes anything that looks like those, even if
  some other part of the app printed it by mistake.
- **Where:** `%APPDATA%\HyperDrive\logs\hyperdrive.log` (and up to 3 older files `hyperdrive.1.log` …),
  on the user's PC only, about 20 MB at most.
- **Sharing:** only by the user: Help → **Copy log for support** puts a filtered copy on the
  clipboard, and **Open logs folder** shows the files. HyperDrive uploads nothing.
- **Removed by:** deleting the folder (any time), uninstall (Batch 18). "Remove all accounts" does
  not delete it (it holds no account data).

## Other local data (for completeness)

| Data | Where | Protection | Removed by |
| --- | --- | --- | --- |
| Google Drive / Dropbox sign-in (refresh tokens) | `%APPDATA%\HyperDrive\accounts\` | Windows DPAPI | Disconnect (one account), Remove all accounts |
| Short-lived access tokens | Memory only | — | App exit, Disconnect |
| Account display name and email (shown in the app) | `%APPDATA%\HyperDrive\accounts\` | Windows DPAPI for the token; name/email as plain JSON in the user's profile | Disconnect, Remove all accounts |
| Local profile id (random, identifies nothing) | `%APPDATA%\HyperDrive\profile.json` | — | Replaced by Remove all accounts |
| Settings (drive letter, "turn on the drive at start", cache size and folder, streaming, detailed logging, update check) | `%APPDATA%\HyperDrive\*.json` | Not personal | Uninstall, when the user says yes |
| Window size, position and maximized state; theme choice (Batch UI-2) | `%APPDATA%\HyperDrive\window-state.json`, `appearance.json` (the theme is also in the app window's own storage) | Not personal | Uninstall (Batch 18) |
| Log (Batch 17) | `%APPDATA%\HyperDrive\logs\` | Filtered (see above); readable by the Windows user | The user; uninstall (Batch 18) |

HyperDrive sends file data and tokens only to Google and Dropbox themselves. There is no analytics
or crash reporting, and the log is never uploaded.

## The update check (Batch 20, [ADR 0012](adr/0012-update-check.md))

30 seconds after it starts and then once a day, the installed app downloads one small file, `version.json`, from
this project's GitHub releases. The request contains the app's version (User-Agent) and no identifier,
cookie, account or file information. GitHub sees the PC's IP address, as for any web request. It can be
turned off in Settings → Updates.
