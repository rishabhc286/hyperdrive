# Windows installer (Batch 18)

One `HyperDrive-Setup-<version>.exe` for Windows 10 and 11 (x64). It contains everything HyperDrive
needs: the Electron app, a private Java runtime, the local agent, the drive program and the WinFsp
installer. Nothing else has to be installed first (no Java, Docker, PostgreSQL or backend).
Design and owner decisions: [ADR 0014](adr/0014-windows-installer.md). Manual test:
[installer-checklist.md](installer-checklist.md).

## What the user sees

1. **Windows SmartScreen** warns, because the installer is **unsigned** for now: "More info" →
   "Run anyway".
2. If WinFsp is missing (or older than the bundled 2.1.25156), the installer explains that HyperDrive
   needs WinFsp, a free driver for the drive letter, shows the WinFsp copyright notice and link, and
   then Windows asks for permission **once** (UAC). If the user says No, or WinFsp can't be installed
   (for example a PC that blocks drivers), the installer stops with a plain message and **nothing is
   installed**. A same or newer WinFsp is kept as it is: **never downgraded**.
3. HyperDrive installs **just for this Windows user** (`%LOCALAPPDATA%\Programs\HyperDrive`), with no
   other permission prompt. Start menu entry always; a desktop shortcut only if the user says Yes.
4. "Run HyperDrive" at the end.

## Upgrade

Run the newer installer. It asks HyperDrive to close (the drive turns off and the background service
stops, as when the window is closed), waits up to 20 s, force-closes anything left (the same as a
Task Manager kill, which is safe: [reliability-checklist.md](reliability-checklist.md) R6), and
replaces the program files. **Accounts, settings, logs and the cache are kept**: they live in
`%APPDATA%\HyperDrive` and `%LOCALAPPDATA%\HyperDrive\cache` (or the cache folder the user chose),
never in the installation folder.

## Uninstall

Settings → Apps → HyperDrive → Uninstall (or Start menu). HyperDrive is closed first, then the
uninstaller asks:

| Question | Default | Yes means |
| --- | --- | --- |
| Delete HyperDrive's cache on this PC? | **Yes** | HyperDrive's own encrypted cache files are removed (default folder and a chosen folder; other files in a chosen folder are never touched) |
| Also remove your connected accounts, settings and logs? | **No** | `%APPDATA%\HyperDrive` is deleted (sign-ins, settings, logs; this also deletes the cache). No reinstall memory |
| Also remove WinFsp? (only if installed) | **No** | WinFsp is uninstalled (one UAC prompt); other programs may use it |

Always removed: the program files, Start menu entry, desktop shortcut, the "Installed apps" entry, and
files from earlier HyperDrive versions in their **exact old formats only** (old sign-in file, old cache
keys, old Roaming cache: the Batch 15 list in `storage/legacy-cleanup.ts`). Nothing changes in Google
Drive or Dropbox; to also cancel HyperDrive's permission there, see Help in the app **before**
uninstalling.

How: the uninstaller starts `HyperDrive.exe --hyperdrive-uninstall-cleanup [--delete-cache]` and waits.
That mode opens no window, starts no agent or drive and contacts nothing; it runs the same tested
cleanup code the app uses (`desktop/src/main/uninstall/uninstall-cleanup.ts`). The uninstaller then
deletes `%APPDATA%\HyperDrive` itself when asked.

### Silent install and uninstall (IT admins, CI)

| Command | Effect |
| --- | --- |
| `HyperDrive-Setup-<v>.exe /S` | Silent install (WinFsp is still installed if needed; Windows still asks for permission unless already elevated) |
| `"%LOCALAPPDATA%\Programs\HyperDrive\Uninstall HyperDrive.exe" /S` | Silent uninstall with the defaults (cache deleted, accounts/settings/logs kept, WinFsp kept) |
| … `/S --keep-cache` | Keep the cache |
| … `/S --delete-app-data` | Also delete accounts, settings and logs |
| … `/S --remove-winfsp` | Also uninstall WinFsp |

Installer exit codes: 0 done; 1223 WinFsp permission refused; 1602 cancelled at the WinFsp step;
2 WinFsp install failed (log: `%TEMP%\HyperDrive-WinFsp-install.log`).

## What is inside (measured 2026-12-06)

| Part | Where (installation folder) | Size |
| --- | --- | --- |
| Electron app (`HyperDrive.exe`, `resources\app.asar`) | root | Electron 45 |
| Java runtime: Temurin 21 trimmed by `jlink` (modules `java.base, java.desktop, java.net.http, java.sql, jdk.httpserver, jdk.crypto.ec`; from `jdeps` on the agent jar, plus `jdk.crypto.ec` for TLS) | `resources\runtime` | 47.4 MiB |
| Local agent | `resources\agent\hyperdrive-agent.jar` | |
| Drive program | `resources\vfs\hyperdrive-vfs.exe` | |
| Licences and notices | `resources\licenses` (+ `LICENSE.electron.txt`, `LICENSES.chromium.html` in the root; `resources\runtime\legal`) | |
| What was bundled (versions, SHA-256) | `resources\build-info.json` | |
| WinFsp 2.1.25156 MSI (SHA-256 `073a70e0…9f7a`) | inside `Setup.exe` only | 2.1 MiB |

**Installer size: 149.8 MiB** (157,118,465 bytes, local build 2026-12-06; the CI build prints its own).
Installed program files: 408.7 MiB (the unpacked build).
The prompt's estimate was 150–250 MB; my earlier estimate (110–140 MB) was too low.

An installed app uses **only** its bundled runtime (`resources\runtime\bin\java.exe`), never `JAVA_HOME`
or `PATH`; if it is missing, the app reports Java as not found rather than using another Java.

## Electron fuses (security.md SEC-L4)

Set at build time by electron-builder (`electronFuses` in `desktop/electron-builder.yml`): RunAsNode
**off**, `NODE_OPTIONS` **off**, `--inspect` arguments **off**, app only from the checked `app.asar`
(embedded ASAR integrity **on**), cookie encryption **on**. `grantFileProtocolExtraPrivileges` stays
**on**: the screens are loaded from `file://` as ES modules, and with it off the window stayed empty
(tested 2026-12-06). Turning it off needs a custom `app://` protocol (later).

## Signing (ready, disabled)

The first release is **unsigned** (owner decision, ADR 0009): SmartScreen warns, and the publisher shows
as unknown. The configuration is ready: `win.signtoolOptions.publisherName` = **Rishabh Chaudhary**
(the owner's choice Q4-A, 2026-12-06; change it in `electron-builder.yml` if the certificate's subject
differs). electron-builder signs `HyperDrive.exe`, the drive program, the bundled `java.exe` and the
installer only when a certificate is configured through the environment:

- `CSC_LINK` = the `.pfx` file (path, or base64 / `file://` per electron-builder's docs) and
  `CSC_KEY_PASSWORD` = its password, or an Azure Trusted Signing setup (`win.azureSignOptions`).

To turn it on later: add the certificate as repository secrets, pass them as `CSC_LINK` /
`CSC_KEY_PASSWORD` to the "Build the installer" step of `.github/workflows/installer.yml` (release runs
only), set the repository variable `SIGNING_REQUIRED=true` and change the signing gate in `release.yml`
from "fail" to "check the secret exists". **Never claim a build is signed unless `Get-AuthenticodeSignature`
says `Valid`.** No certificate has been bought (roadmap "Later").

## Building it

Locally (Windows, from the repository root; nothing is installed machine-wide):

```powershell
cd agent;   .\mvnw.cmd -DskipTests package          # agent\target\hyperdrive-agent.jar (stop the app first: jar lock)
C:\path\to\repo\vfs\build.cmd                        # vfs\build\hyperdrive-vfs.exe (PowerShell, full path)
cd desktop; npm ci; npm run build
node scripts/installer/prepare.mjs --jdk <Temurin 21 JDK folder>   # downloads + checks the WinFsp MSI, jlink
npx electron-builder --win --x64 --publish never     # desktop\dist\HyperDrive-Setup-<version>.exe
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\installer\smoke.ps1 -Setup dist\HyperDrive-Setup-<v>.exe -KeepCache
```

`prepare.mjs` needs a full JDK 21 (with `jmods`), refuses another major version, verifies the WinFsp MSI's
SHA-256, and writes `desktop/installer-staging/` (git-ignored).

**OAuth client ids and the Google secret (owner decisions 2026-12-06; reasoning in ADR 0010 §5):**
- **Client ids:** every installer build gets the Google client id and the Dropbox app key. In CI they come
  from the repository **variables** `HYPERDRIVE_GOOGLE_CLIENT_ID` and `HYPERDRIVE_DROPBOX_APP_KEY` (Settings →
  Secrets and variables → Actions → Variables). If one is unset, that provider can't be connected.
- **Google client secret:** embedded **only in release builds**. It comes from the repository **secret**
  `HYPERDRIVE_GOOGLE_CLIENT_SECRET` (Settings → Secrets and variables → Actions → Secrets) and reaches only
  the desktop build step of the release run, as an environment variable. It is never in the repository, a
  committed file, PR/CI builds or local installer builds. The release job fails early if either id or the
  secret is missing (checks presence and format only, never prints them).
- **The build check:** `scripts/installer/no-google-secret.mjs` runs in `prepare.mjs` and as electron-builder's
  `beforePack` hook. It **fails the build** if the built app contains a Google client secret (the `GOCSPX-`
  form or the configured value; never printed). The only exception is the release workflow in GitHub
  Actions on a `v*` tag.
- **What that means:** only release builds can connect Google Drive. Google requires the secret for this
  Desktop client (observed live 2026-12-01: "client_secret is missing"). PR, manual and local installer
  builds can connect Dropbox only (PKCE, no secret).
- **Local installer builds:** `npm run build` reads `desktop/.env.local`, which also holds the secret for
  `npm run dev`. So build installers with `$env:MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET='unset'`, a value
  the app ignores. An empty value doesn't work in PowerShell because it deletes the variable.

CI: `.github/workflows/installer.yml`, called by `ci.yml` on every PR and by `release.yml` on tags.
Job 1 builds `Setup.exe` + `.sha256` (artifact `installer`, 14 days). Job 2 runs `smoke.ps1
-ExpectWinFspInstall` on a **second, clean runner** (no WinFsp, no HyperDrive): install, WinFsp installed
quietly, launch with `JAVA_HOME` and `PATH` Java removed, upgrade over the running app, uninstall. PR
builds carry only the two client ids from the repository variables (no secret); release builds also embed
the Google client secret from the repository secret (above). Release builds attach
the installer and its checksum to the draft release (SHA256SUMS.txt, build-provenance attestation).
Whether the installer jobs become required checks is decided after measuring their time on the first
runs (owner, 2026-12-06): if they add more than 10–15 minutes per PR, they move to release tags only.

## Not covered yet

- A real clean PC or virtual machine, Windows 10, other languages and scaling: Batch 20.
- A PC that blocks driver installs (the installer's refusal path is written and its message reviewed,
  but not run against a real block).
- Signing (no certificate), auto-update (ADR 0012 plans an update **check** in Batch 20).
- Tray icon and Windows sign-in auto-start: not in the Batch 18 prompt.
