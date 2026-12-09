# Manual checklist: cache settings, eviction and cleanup (Batch 15)

What the automatic tests can't show: the real Settings screen, a real mounted drive, real free
space, a real folder picker and real files in `%APPDATA%` / `%LOCALAPPDATA%`. Background:
[cache.md](cache.md#settings-location-and-cleanup-batch-15).

**Before you start**
- Live sign-in must work first ([sign-in.md](sign-in.md), at least steps 2 and 6), because only
  Dropbox reads are cached and they need a connected Dropbox account.
- Use only the `HyperDrive-test-files` folders (`HD-Test`, `HD-Stream`).
- Run `npm run dev` from `desktop`. No backend, no Docker.
- Label each result *Passed live* / *Failed* / *Not executed*.
- In Explorer, turn on hidden items to see `AppData`.

| # | Do this | Expected |
| --- | --- | --- |
| 1 | **First start of this build.** Before starting, note whether `%APPDATA%\HyperDrive\session\refresh-token.json`, `%APPDATA%\HyperDrive\cache-keys\` and `%APPDATA%\HyperDrive\agent\cache\` exist. Start the app | The console shows `cleanup of files from earlier versions: removed …`. The old `session` folder and the old `agent\cache` folder are gone. `cache-keys` holds at most one file (the new profile's). `profile.json` exists |
| 2 | Settings → **Cache** | Shows Used, Folder `…\AppData\Local\HyperDrive\cache (default)` and free space on C: with the reserve ("always leaves N free"). The 5 GB preset is highlighted |
| 3 | Turn on drive H: (Home), copy `HD-Stream\hd-64mib.bin` from the **Dropbox** account to the desktop, then refresh Settings | Used grows to about 64 MB. Files appear under `%LOCALAPPDATA%\HyperDrive\cache\v1\…\*.hdc`. Nothing new appears under `%APPDATA%\HyperDrive\agent\` |
| 4 | Do the same with a **Google Drive** file | Batch 25: Used grows too (Google pieces are stored after a version check, ADR 0015) |
| 5 | Set a **custom** size of `0.1` GB | Message: "The smallest cache is 256 MB, so the limit was set to 256 MB." |
| 6 | Custom `5000` GB | Message: the largest cache is 1 TB (or, if C: has less free space, "Only N fits on the cache drive…") |
| 7 | **Eviction:** at 256 MB, copy `bbb-index-at-start.m4v` and `bbb-index-at-end.m4v` (≈121 MB each) from Dropbox, then `hd-64mib.bin` again | Used never goes above 256 MB (refresh several times while copying). Settings → Advanced → Local chunk cache → Evictions increases. Every copied file is complete (compare SHA-256 with `SHA256-manifest-stream.txt`) |
| 8 | Press **20 GB**, then **5 GB (default)** | Each applies at once ("Cache limit set to …") |
| 9 | Press **Off**, then play `bbb-index-at-end.m4v` from Dropbox in VLC and jump around in it | Message "Cache turned off…". Used drops to 0 at once. Playback and seeking work. No new `.hdc` files appear |
| 10 | Turn the cache back on (5 GB). Start playing a Dropbox video in VLC and, while it plays, Settings → **Clear cache…** → confirm | The confirmation explains that open files keep working. Playback continues without an error. Used goes to (about) 0 and stays low for chunks that were already downloading |
| 11 | **Change folder…** → confirm → pick a folder on another *local* drive (or a new folder on C:) | The drive is turned off and the background service restarts (Settings → Advanced → Local agent shows it starting). Message: "The cache now uses …\HyperDrive cache. Removed N file(s)…". The old folder has no `.hdc` files left. Mount again, copy a Dropbox file: new `.hdc` files appear in the new folder |
| 12 | Change folder → pick a **USB stick**, a **network drive**, or the **H:** drive | Refused: "That folder can't hold the cache…". Nothing is unmounted or deleted |
| 13 | **Use default folder…** → confirm | Back to `…\AppData\Local\HyperDrive\cache`; the chosen folder's `HyperDrive cache` subfolder is emptied and removed |
| 14 | **Low disk (optional, only if you have a small spare drive or partition):** move the cache folder there, fill the drive until less than the reserve (5 % of the drive, at least 2 GB and at most 10 GB; shown in Settings) is free, then copy a Dropbox file | Settings → File cache and Performance show the highlighted status **"Cache paused: low disk space"**; the size limit you chose is unchanged. The copy still completes and is correct. Free some space: caching resumes by itself |
| 15 | **Unplugged drive (optional):** with the cache folder on a USB-connected *fixed* disk, close the app, unplug it, start the app and copy a Dropbox file | The state says the cache folder's drive can't be reached. Reads still work |
| 16 | Settings → **Remove all accounts…** → Cancel, then again → **Remove all accounts** | The confirmation says nothing is revoked at Google or Dropbox. After removing: "Removed 2 accounts and N cached file pieces…". Accounts is empty, the drive is unmounted, `%APPDATA%\HyperDrive\accounts\` and `cache-keys\` are empty (or gone), the cache folder has no `.hdc` files, and `profile.json` has a new id. Settings such as the drive letter and cache size are unchanged |
| 17 | Connect Dropbox again and copy a file | Works. A new key file appears in `cache-keys` and new `.hdc` files appear in the cache folder |
| 18 | Search the `npm run dev` console output for `ya29.`, `sl.`, `refresh_token`, `code=`, `state=` | Nothing found (the cleanup line shows counts only) |

**Not covered here:** uninstall cleanup (Batch 18), and the cache-during-a-read, low-disk and network-loss cases of
[reliability-checklist.md](reliability-checklist.md) (Batch 17).
