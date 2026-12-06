# Installer checklist (Batch 18): install, upgrade, uninstall by hand

For a person at the PC. Label every result **Passed live** / **Failed** / **Not executed (reason)**.
Use only the `HyperDrive-test-files` folders when opening files. Before you start: close any
HyperDrive started from the source code (`npm run dev`), and note whether WinFsp is installed
(Settings → Apps → search "WinFsp", note its version).

| # | Step | Expected result |
| --- | --- | --- |
| I1 | Double-click `HyperDrive-Setup-<version>.exe` | SmartScreen: "Windows protected your PC" (unsigned). "More info" → "Run anyway" works |
| I2 | **WinFsp missing** (spare PC/VM only): continue | A message explains WinFsp (free driver for the drive letter), shows "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos" and the link; then one Windows permission prompt; then the HyperDrive pages. No other permission prompt |
| I3 | **WinFsp missing**: answer **No** at the Windows prompt | "WinFsp was not installed, so HyperDrive was not installed either". Settings → Apps has no HyperDrive; no Start menu entry; `%LOCALAPPDATA%\Programs\HyperDrive` doesn't exist |
| I4 | **WinFsp 2.1 or newer installed** (this PC) | No WinFsp message and no permission prompt at all. WinFsp's version in Settings → Apps is unchanged afterwards (never downgraded) |
| I5 | Finish the install; answer the desktop shortcut question | Start menu → HyperDrive exists; desktop shortcut only if you said Yes; "Run HyperDrive" opens the app |
| I6 | Settings → Apps → HyperDrive | Publisher "Rishabh Chaudhary", version = the installer's |
| I7 | In the app: Help → About HyperDrive | GPL line and the WinFsp notice with `github.com/winfsp/winfsp` |
| I8 | Connect (or keep) accounts, turn on the drive, open `HD-Test\hd-test.mp4` from the drive in VLC | Plays. Task Manager → Details → `java.exe` → right-click → Open file location: it is inside `...\Programs\HyperDrive\resources\runtime\bin` (not a Java you installed) |
| I9 | **Upgrade:** with the app open and the drive on, run the same or a newer installer | It says HyperDrive is being closed, closes it, installs. Start HyperDrive: accounts are still connected, settings kept, Settings → Cache shows the same cache size as before |
| I10 | **Uninstall, defaults:** Settings → Apps → HyperDrive → Uninstall; answer Yes / No / No | HyperDrive closes; folder `%LOCALAPPDATA%\Programs\HyperDrive` is gone; Start menu entry and desktop shortcut gone; `%LOCALAPPDATA%\HyperDrive\cache` gone (or empty); `%APPDATA%\HyperDrive` still there; WinFsp still installed |
| I11 | Install again | Accounts are still connected (kept data); the drive turns on |
| I12 | **Uninstall, remove everything:** answer Yes / Yes / Yes | `%APPDATA%\HyperDrive` gone; one Windows permission prompt for WinFsp, then WinFsp gone from Settings → Apps. Google Drive and Dropbox files unchanged (check in the browser) |
| I13 | **Uninstall while the drive is on and a file is open in VLC** | HyperDrive is closed first; VLC reports a read error; no `hyperdrive-vfs.exe` or HyperDrive `java.exe` left (Task Manager → Details) |

Silent variant (admins): see [installer.md](installer.md#silent-install-and-uninstall-it-admins-ci);
the automated version is `desktop/scripts/installer/smoke.ps1`.

## Results

| Date | Step | Result | Notes |
| --- | --- | --- | --- |
| 2026-12-06 | Silent I4, I9, I10 (`smoke.ps1 -KeepCache` on the development PC, WinFsp 2.1.25156 already installed) | Passed live (automated, 31/31) | Upgrade closed the running app gracefully (log: "HyperDrive is closing", agent `shutdown_requested`). Uninstall with `--keep-cache` (the owner's cache kept); the default cache deletion is covered by CI and unit tests |
| 2026-12-06 | Packaged app (unpacked build) with real accounts: drive on, `live-drive-check.mjs` | Passed live (62/62) | Bundled Java + bundled drive program; Dropbox chunks cached (13 new encrypted files) |
| 2026-12-06 | Uninstall cleanup mode of the packaged app (`--hyperdrive-uninstall-cleanup --delete-cache`, throwaway user-data and `LOCALAPPDATA` folders) | Passed with fixture only | Exit 0 in 0.7 s; old sign-in file, old cache key and cache removed; other files kept; no window, agent or drive started |
| | I1–I3, I5–I8, I11–I13 (dialog flows) | Not executed | Needs the owner at the PC (and a spare PC/VM for I2–I3) |
