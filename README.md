# HyperDrive

[![CI](https://github.com/rishabhc286/hyperdrive/actions/workflows/ci.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/ci.yml)
[![Security](https://github.com/rishabhc286/hyperdrive/actions/workflows/security.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/security.yml)
[![CodeQL](https://github.com/rishabhc286/hyperdrive/actions/workflows/codeql.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/rishabhc286/hyperdrive)](https://github.com/rishabhc286/hyperdrive/releases/latest)

**Your Google Drive and Dropbox files, together on one drive letter in File Explorer.**

HyperDrive is a free, open-source Windows app. Connect your Google Drive and Dropbox accounts, turn on
drive **H:**, and open your cloud files with the apps you already use, for example Edge for PDFs or VLC
for videos. Files are downloaded only when you open them, so they don't fill your disk first.

- **Read-only:** HyperDrive never uploads, changes or deletes anything in your clouds.
- **Everything stays on your PC:** there is no HyperDrive server and no HyperDrive account. Your sign-ins
  are encrypted with Windows (DPAPI) and go only to Google and Dropbox.
- **Free and open source** (GPL-3.0).

## Download (beta)

**[Download HyperDrive for Windows](https://github.com/rishabhc286/hyperdrive/releases/latest)**:
`HyperDrive-Setup-<version>.exe`, Windows 10 or 11, 64-bit. Install and use steps:
**[docs/beta-install.md](docs/beta-install.md)**.

This is an early beta:

- The installer is **not signed** yet, so Windows SmartScreen warns: click **More info → Run anyway**.
- **Dropbox** works for anyone.
- **Google Drive is invite-only** until Google approves the app. Only invited test users can connect, and
  Google asks them to reconnect about once a week.
- The installer includes everything it needs (its own Java runtime and the free
  [WinFsp](https://github.com/winfsp/winfsp) driver for the drive letter). Installing WinFsp needs one
  administrator prompt.

To check a download: compare its SHA-256 with `SHA256SUMS.txt` on the release page. Every release file also
has a GitHub build attestation (`gh attestation verify <file> --repo rishabhc286/hyperdrive`).

## What it does

- **Google Drive** (My Drive) and **Dropbox**, several accounts of each, side by side on one drive
  (default `H:`; the letter can be changed).
- **Opens files on demand** in pieces of at most 4 MiB, with read-ahead for videos and other files read
  from start to end, so playback can start before the whole file has arrived.
- **Encrypted local cache** for Dropbox and Google Drive (AES-256-GCM, key protected by Windows; size,
  folder and Off in Settings; pauses when the disk is low). Google pieces are stored only after a check
  made after the download confirms the file's version is unchanged
  ([ADR 0015](docs/adr/0015-faster-seeks-google-cache-and-warm-connections.md)).
- **Disconnect** removes an account from this PC (its saved access and cache). **Remove HyperDrive's access
  at Dropbox** also cancels the permission at Dropbox; for Google, the app links to your Google Account page.
- Plain-language app with light and dark themes, keyboard and screen-reader support, and a redacted support
  log (**Help → Report a problem**).

## Not supported yet

- Writing: no upload, edit, rename or delete (by design for now).
- Offline use: files need an internet connection when opened (the cache is not an offline copy).
- Google **Shared drives** and **Shared with me**, Google Docs/Sheets/Slides export, shortcuts; OneDrive.
- macOS and Linux.
- Automatic updates (HyperDrive only tells you about a new version) and a signed installer.

## Status and roadmap

HyperDrive is in a friends beta. Next steps: testing on more PCs, domain and website, a closed beta, then
Google verification and Dropbox production approval: [docs/launch-plan.md](docs/launch-plan.md). Details:
[docs/roadmap.md](docs/roadmap.md) · progress log: [docs/progress.md](docs/progress.md) · what was verified
live and how: [docs/verification.md](docs/verification.md).

## Privacy and security

- HyperDrive asks Google for `drive.readonly` (plus your name and email to label the account) and Dropbox
  for read-only scopes (`account_info.read`, `files.metadata.read`, `files.content.read`).
- Tokens are kept encrypted on your PC; file contents go straight from Google or Dropbox to your PC.
- Details: [docs/privacy-notes.md](docs/privacy-notes.md), [docs/security.md](docs/security.md),
  [threat model](docs/threat-model.md). Report security problems as described in [SECURITY.md](SECURITY.md).

## How it works

| Part | Technology | Folder |
| --- | --- | --- |
| Desktop app (UI, account connection, settings) | Electron, React, TypeScript, Vite | [`desktop/`](desktop) |
| Local agent (provider reads, read-ahead, encrypted cache) | Java 21, loopback-only HTTP API | [`agent/`](agent) |
| Virtual drive (the `H:` drive) | C++20, WinFsp 2.1 | [`vfs/`](vfs) |

The app connects Google Drive and Dropbox itself (OAuth with PKCE and a loopback redirect), starts the agent,
and mounts the drive. The drive asks the agent for byte ranges; the agent reads them directly from the
provider. Architecture: [docs/architecture.md](docs/architecture.md) · design decisions:
[docs/adr/](docs/adr).

The `backend/` folder holds an older self-hosted server design. It is **unsupported** and not part of the app
or the installer ([backend/README.md](backend/README.md), [ADR 0009](docs/adr/0009-release-model-c-local-only.md)).

## Building from source (developers)

Requirements: Windows 10/11 x64, Node.js 22.12+ (CI uses 24), JDK 21+, and for the drive program Visual
Studio 2022 Build Tools (C++) plus WinFsp 2.1 with its Developer SDK. Maven isn't needed (use `mvnw.cmd`).

```powershell
cd agent;   .\mvnw.cmd verify; cd ..          # builds agent\target\hyperdrive-agent.jar
cd vfs;     .\build.cmd;       cd ..          # builds vfs\build\hyperdrive-vfs.exe + native unit tests
cd desktop; npm ci
Copy-Item .env.example .env.local             # fill in your OWN Google "Desktop app" client and Dropbox app key
npm run dev                                   # starts the app; it starts the agent itself
```

Forks must use their own Google OAuth client and Dropbox app: setup steps are in
[docs/sign-in.md](docs/sign-in.md#provider-console-setup-owner-once). More: [docs/development.md](docs/development.md),
[docs/installer.md](docs/installer.md) (building `Setup.exe`), [CONTRIBUTING.md](CONTRIBUTING.md).

Checks (also run by GitHub Actions on every pull request, see [docs/ci.md](docs/ci.md)):

```powershell
cd agent;   .\mvnw.cmd verify
cd desktop; npm run typecheck; npm run lint; npx vitest run; npm run build
cd vfs;     .\build.cmd
```

Problems: [docs/troubleshooting.md](docs/troubleshooting.md).

## License

HyperDrive is free software, licensed under the **GNU General Public License v3.0 only**
(`GPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

- **Your rights:** you may use, study, share and modify it. If you distribute modified versions,
  you must make their source available under the same license.
- **WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos**
  (<https://github.com/winfsp/winfsp>): the virtual drive links WinFsp's DLL, licensed under GPLv3
  with a FLOSS exception. The Windows installer ships the **unmodified** WinFsp 2.1 MSI, which that
  exception allows for free software like HyperDrive, on condition that this notice and link appear in
  the app (Help → About HyperDrive) and its documentation
  ([ADR 0014](docs/adr/0014-windows-installer.md)). nlohmann/json (MIT) is used by the drive program
  ([vfs/README.md](vfs/README.md#third-party-components)). All notices of bundled components ship in the
  installer (`resources\licenses`).
- **The released app** is the desktop app, agent and virtual drive. The unsupported `backend/` stays in this
  repository under the same license but isn't part of the release. Forks that connect to Google or Dropbox
  must use their own OAuth client ids and app keys.
- **Dependencies** keep their own licenses. Electron, React and Vite use MIT; Jackson uses Apache-2.0.
  Both are compatible with GPL-3.0.
