# HyperDrive

[![CI](https://github.com/rishabhc286/hyperdrive/actions/workflows/ci.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/ci.yml)
[![Security](https://github.com/rishabhc286/hyperdrive/actions/workflows/security.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/security.yml)
[![CodeQL](https://github.com/rishabhc286/hyperdrive/actions/workflows/codeql.yml/badge.svg)](https://github.com/rishabhc286/hyperdrive/actions/workflows/codeql.yml)

HyperDrive is a Windows desktop application, in early development, that will bring
**Google Drive** and **Dropbox** together behind one read-only virtual drive in File Explorer.
Files will stream on demand in 4 MiB chunks and be cached on the local disk, so they don't need
to be downloaded in full first.

> **Trying it (friends beta, v0.1.0):** install and use steps are in
> [docs/beta-install.md](docs/beta-install.md). The installer is unsigned, and Google Drive is invite-only
> until Google approves the app.

> **Status: read-only browsing and a read-only virtual drive (development builds).** You can sign
> in with Google (which creates a HyperDrive account), choose a username, then **separately**
> connect Google Drive and Dropbox accounts and browse them in one "All storage" view. A local
> **agent** reads file contents directly from the providers in bounded 4 MiB pieces, with an
> encrypted cache for eligible Dropbox reads, and a **WinFsp drive** (default `H:`) shows your
> accounts in Explorer and lets applications **read** files on demand. Nothing can be written.
> Verified live with real Google Drive and Dropbox test accounts (sign-in, browsing, reads through
> the drive with SHA-256 equality; see [docs/verification.md](docs/verification.md)) and with a
> deterministic fixture provider. Application compatibility is claimed only for what was run:
> Windows file APIs, Explorer copy/properties/zip folder, the Windows image decoder, Edge (PDF) and
> VLC (open/seek, headless). See
> [docs/progress.md](docs/progress.md).

> **Batch 15 (in review):** cache controls in Settings (size, Off, folder, Clear, low-disk pause) and
> "Remove all accounts from this PC"; see [docs/cache.md](docs/cache.md#settings-location-and-cleanup-batch-15).
>
> **Batch 14 (merged; connecting Google Drive and Dropbox, mounting H: and opening files passed live on 2026-12-01,
> owner-reported; Disconnect, revoke and 7-day expiry not run live yet):** the app now connects Google Drive and Dropbox **itself**. There is no
> HyperDrive sign-in and no backend; see [docs/sign-in.md](docs/sign-in.md) for setup and the live
> test checklist. The backend below is kept but **unsupported** ([backend/README.md](backend/README.md)).
> Older sections of this README still describe the self-hosted design.
>
> **Release model (decided 2026-12-01): everything on your PC.** The public release will be a
> desktop app only, with no HyperDrive server and no HyperDrive account. You connect Dropbox
> (Google Drive: invite-only while Google's app review is pending) straight from the app. Tokens,
> cache and file data stay on your PC (Windows DPAPI). It is free to use; at most an optional
> donate link. The code below still describes today's **self-hosted development architecture**
> (Spring Boot + PostgreSQL), which stays in the repository but won't be shipped. The plan is in
> [ADR 0009](docs/adr/0009-release-model-c-local-only.md) and [docs/roadmap.md](docs/roadmap.md)
> (all next batches are proposed, not built).

The launch website is a separate project and is not part of this repository.

## What exists so far

- **Batch 1 (foundation):** Electron + React desktop shell, Spring Boot backend with
  liveness/readiness endpoints, Docker Compose for PostgreSQL (and optional Redis).
- **Batch 2 (accounts):**
  - Google sign-in through the system browser, with a PKCE-protected loopback handoff to the app.
  - A HyperDrive account is created automatically on first sign-in, followed by first-time
    username onboarding.
  - Opaque device sessions: 15-minute access tokens and rotating refresh tokens with replay
    detection.
  - The desktop stores sessions with OS encryption (Electron `safeStorage`).
  - Sign-out revokes the session on the server when it can be reached.

- **Batch 3 (Google Drive, read-only browsing):**
  - "Connect Google Drive" is a separate consent flow from sign-in. It requests
    `drive.readonly` (a restricted scope), and any Google account can be connected, including a
    different one from the sign-in account.
  - Google tokens stay on the backend, encrypted with AES-256-GCM. They never reach the desktop.
  - Browse My Drive folders with pagination, see real metadata (type, size, modified time), and
    disconnect without signing out.

- **Batch 4 (Dropbox, unified browsing):**
  - "Connect Dropbox" uses its own consent flow, with read-only scopes
    `account_info.read files.metadata.read` and offline access. Its tokens are encrypted on the
    backend like Google's.
  - Several Google Drive and Dropbox accounts can coexist.
  - **All storage** is a virtual root that lists accounts. The same file table, breadcrumbs and
    pagination work for both providers.
  - Dropbox is optional: without `DROPBOX_APP_KEY` the backend still starts and Dropbox shows
    as not configured.
  - Provider support matrix: [docs/architecture.md](docs/architecture.md#provider-support-matrix).

- **Batch 5 (local agent):**
  - A Java 21 agent (`agent/`) that the desktop app starts and supervises.
  - It speaks an authenticated loopback status API: `127.0.0.1`, a per-launch secret over stdin,
    and a validated handshake.
  - Restarts are bounded, and shutdown targets only the agent process the app started.
  - Status appears on the Overview and in Settings. Details: [docs/local-agent.md](docs/local-agent.md).

- **Batch 6 (bounded provider reads through the agent):**
  - The backend delegates a short-lived provider **access** token for one owned account to the
    agent, through the desktop main process (`POST /api/v1/accounts/{id}/read-credentials`).
    Refresh tokens never leave the backend.
  - The agent reads **one bounded byte range** (at most 4 MiB = 4,194,304 bytes) **directly from
    Google Drive or Dropbox**. The backend never proxies file contents.
  - A **Verify file read** diagnostic in Files shows only bytes requested and received, elapsed
    time and a SHA-256 digest. No bytes reach the UI or disk. It is not opening, playback,
    caching or a mounted drive.
  - New Dropbox connections request `files.content.read`; older Dropbox connections must be
    reconnected before reads work.
  - Trade-offs and honest limits: [ADR 0002](docs/adr/0002-provider-access-token-delegation.md).

- **Batch 7 (encrypted local chunk cache):**
  - The agent keeps an **encrypted** (AES-256-GCM), **bounded** (default 5 GiB) cache of 4 MiB
    chunks under its data directory, with LRU eviction, crash-safe publication and
    clear/disconnect/logout cleanup.
  - **Only reads bound to one exact file version are cached:** Dropbox `rev:` reads that Dropbox
    confirms.
  - **Google Drive reads are never cached** (Drive can't pin a ranged read to a version). They
    bypass the cache with an explicit reason.
  - The per-user key is created by the desktop and protected with Windows DPAPI. Without OS
    protection the disk cache is off, and reads still work.
  - Real cache metrics are on **Performance**; the size limit and **Clear cache** are in
    **Settings**. Verify file read shows hit, miss or bypass and the bytes fetched.
  - The cache is not offline access, and nothing has been verified against live Dropbox or Google.
  - Design: [docs/cache.md](docs/cache.md) · [ADR 0003](docs/adr/0003-cache-consistency-and-key-lifecycle.md).

- **Batch 8 (read-only virtual drive, metadata):**
  - A C++ WinFsp program (`vfs/`) mounts a read-only drive (default `H:`, configurable D–Z) on
    **Overview → Virtual drive → Mount**. The root has one folder per connected account; below
    are its real folders and file details.
  - (Batch 8 alone served metadata only; Batch 9 below adds file content.) Writes fail as
    write-protected.
  - Authorization is scoped: a 15-minute backend **metadata grant** (metadata routes only) and a
    per-mount agent **capability** (VFS routes only). The VFS never sees provider tokens, session
    tokens, cache keys or the agent's secret.
  - Requires WinFsp (installed by you) and building `vfs\build.cmd`.
  - Verified on a real WinFsp mount with fixture data and with the real agent against a local
    stand-in backend; **not** yet with live Google Drive or Dropbox accounts.
  - Details: [docs/virtual-drive.md](docs/virtual-drive.md) ·
    [ADR 0004](docs/adr/0004-vfs-transport-and-scoped-metadata-authorization.md).

- **Batch 10 (verification and hardening):** first **live** runs against real Google Drive and
  Dropbox accounts: sign-in, separate connections, browsing, and files read through the mounted
  drive with SHA-256 equality on both providers; Dropbox proves file revisions, so its chunks are
  cached. Six defects fixed, including two found only live (agent cut off requests after 5 s;
  mounting never started the cache). Measured: uncached reads cost ~1 s each, so Google Drive is slow
  for apps that read in small pieces. Full record: [docs/verification.md](docs/verification.md).
- **Batch 9 (file content through the drive):**
  - Applications can read files on the mounted drive. The VFS asks the agent for byte ranges
    through **opaque, agent-owned read handles**; the agent reads them with the existing Batch 6/7
    engine (direct provider reads, Dropbox encrypted chunk cache, Google uncached). File bytes
    never pass through the backend, Electron or React.
  - Each handle is validated against fresh backend metadata and bound to one mount generation,
    account and file. Dropbox handles stay on the revision seen at open and fail if it disappears;
    Google reads detect size changes but not same-size changes (documented limitation).
  - Large Windows reads are split into ≤ 4 MiB agent reads; EOF, files over 4 GiB, concurrent
    readers, unmount with reads in flight, VFS and agent crashes are tested on a real mount with a
    test-only fixture provider (`vfs/tests/content-mount-check.mjs`).
  - Delegated provider credentials are renewed on the agent's request by the desktop's main
    process, with the signed-in session; no window needs to be open.
  - The Virtual drive card shows "read-only virtual drive" and the agent's real read counters.
  - Details: [docs/virtual-drive.md](docs/virtual-drive.md) ·
    [ADR 0005](docs/adr/0005-mounted-content-reads.md).

Design and security details: [docs/authentication.md](docs/authentication.md) ·
[docs/google-drive.md](docs/google-drive.md) · [docs/dropbox.md](docs/dropbox.md) ·
[docs/security.md](docs/security.md) · [docs/architecture.md](docs/architecture.md)

## Not implemented yet

- Google Shared drives / "Shared with me", opening or downloading whole files, exporting native
  documents, following shortcuts or links, OneDrive.
- Prefetching, playback/media preview, full-file downloads and throughput metrics. Reads happen
  only through the Verify file read diagnostic.
- Persistent caching of Google Drive content: no version-pinned ranged reads (see ADR 0003).
- A released installer: Batch 18 builds an **unsigned** `HyperDrive-Setup-<version>.exe` (bundled Java
  runtime, drive program and WinFsp; see [docs/installer.md](docs/installer.md)), but nothing has been
  released yet. Development still uses your JDK 21+.
- Google OAuth verification: `drive.readonly` is a restricted scope. HyperDrive is unverified
  and runs in Google's Testing mode, with at most 100 test users and a 7-day authorization expiry.
  See [docs/google-drive.md](docs/google-drive.md).
- Username editing, and a device list or "sign out everywhere".
- Code signing, auto-update, and production deployment hardening of the (unsupported) backend.

## Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| Windows 10/11 | x64 | Running the desktop app (target platform) |
| Node.js | 22.12+ (tested with 24.19.0) and npm | Desktop |
| JDK | 21 or newer (tested with JDK 25, compiled for Java 21) | Backend |
| Docker Desktop | Compose v2 | PostgreSQL for sign-in, and the backend's database tests (Testcontainers) |
| Google Cloud OAuth client | "Web application" type | Real sign-in only; see [setup](docs/authentication.md#google-cloud-console-setup) |

Maven is not required: use the bundled wrapper (`mvnw.cmd`). Electron downloads its binary into
`desktop/node_modules` the first time it runs.

## Setup (Windows PowerShell)

```powershell
cd C:\path\to\Hyperdrive
cd desktop; npm ci; cd ..
cd backend; .\mvnw.cmd verify; cd ..     # needs Docker running for the database tests
cd agent;   .\mvnw.cmd verify; cd ..     # builds agent\target\hyperdrive-agent.jar (no Docker needed)
```

## Run: health-only mode (no database, no sign-in)

```powershell
# Window 1
cd C:\path\to\Hyperdrive\backend
.\mvnw.cmd spring-boot:run

# Window 2
cd C:\path\to\Hyperdrive\desktop
npm run dev
```

The app shows **"Sign-in isn't enabled"**, because the backend is running without the `auth`
profile. Nothing simulates a login.

## Run: with Google sign-in

1. Create a Google OAuth client (**Web application**) with the redirect URI
   `http://127.0.0.1:18080/login/oauth2/code/google`. Step-by-step:
   [docs/authentication.md](docs/authentication.md#google-cloud-console-setup).
2. Start PostgreSQL:
   ```powershell
   cd C:\path\to\Hyperdrive
   Copy-Item .env.example .env   # edit POSTGRES_PASSWORD; change POSTGRES_PORT if 5432 is taken
   docker compose up -d postgres
   docker compose ps             # wait for "healthy"
   ```
3. Backend (window 1). The variables apply to this window only:
   ```powershell
   cd C:\path\to\Hyperdrive\backend
   $env:SPRING_PROFILES_ACTIVE = "auth"
   $env:HYPERDRIVE_DB_URL = "jdbc:postgresql://127.0.0.1:5432/hyperdrive"   # use your POSTGRES_PORT
   $env:HYPERDRIVE_DB_PASSWORD = "<POSTGRES_PASSWORD from .env>"
   $env:GOOGLE_CLIENT_ID = "<client id>"
   $env:GOOGLE_CLIENT_SECRET = "<client secret>"
   $env:HYPERDRIVE_PUBLIC_BASE_URL = "http://127.0.0.1:18080"
   # Encrypts stored Google Drive tokens. 32 random bytes, base64 (generate once, keep it safe):
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
   $env:HYPERDRIVE_CREDENTIAL_KEY = [Convert]::ToBase64String($b)   # store this value; reuse it next time
   .\mvnw.cmd spring-boot:run
   ```
4. Desktop (window 2):
   ```powershell
   cd C:\path\to\Hyperdrive\desktop
   npm run dev
   ```
5. Click **Continue with Google**, finish in the browser, then choose a username.
6. Optional: **Cloud Accounts → Connect Dropbox**. First create a Dropbox app (Full Dropbox,
   scopes `account_info.read` + `files.metadata.read` + `files.content.read`, redirect URI
   `http://127.0.0.1:18080/api/v1/storage-connections/dropbox/callback`), then set
   `$env:DROPBOX_APP_KEY` and `$env:DROPBOX_APP_SECRET` in the backend window before step 3.
   See [docs/dropbox.md](docs/dropbox.md#dropbox-app-setup).
7. Optional: **Cloud Accounts → Connect Google Drive**. This first needs the Drive API enabled
   and the redirect URI `http://127.0.0.1:18080/api/v1/storage-connections/google/callback`
   added to the same OAuth client; see [docs/google-drive.md](docs/google-drive.md#google-cloud-setup).
   Then browse it under **Files**.

To run the built app instead of the dev server: `npm run build`, then `npm start`.

**Live verification:** the full configuration runbook (Google Cloud project, Dropbox app, callback
URLs, scopes, test users, environment variables with PostgreSQL on port 55432), test files and the
record of what has been verified live is [docs/live-verification.md](docs/live-verification.md).

### Which process reads which setting

Only Docker Compose reads `.env`. The backend and the desktop read environment variables from
the PowerShell window that starts them. [.env.example](.env.example) documents every variable.
The Google client secret is used by the backend only; never put it in desktop configuration.

## Checks

```powershell
cd backend;  .\mvnw.cmd verify;  cd ..        # unit + PostgreSQL integration tests (Docker required)
cd agent;    .\mvnw.cmd verify;  cd ..        # agent unit + real-process tests, builds the jar
cd desktop;  npm run check;      cd ..        # typecheck, lint, tests (incl. a real agent smoke test if the jar exists), build
cd vfs;      .\build.cmd;        cd ..        # native VFS build + unit tests (needs VS 2022 C++ and the WinFsp SDK)
docker compose --env-file .env.example config -q
```

If Docker isn't running, the backend's database tests are **skipped** (reported as skipped,
not passed).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| App says "Sign-in isn't enabled" | Start the backend with `$env:SPRING_PROFILES_ACTIVE = "auth"` (and the other variables above). |
| App says "HyperDrive isn't ready" | The backend can't reach PostgreSQL. Check `docker compose ps`, `HYPERDRIVE_DB_URL` (port!) and `HYPERDRIVE_DB_PASSWORD`. |
| Backend fails with `Client id of registration 'google' must not be empty` | Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the backend window. |
| Backend fails with `HYPERDRIVE_CREDENTIAL_KEY is not set` / `must decode to exactly 32 bytes` | Generate a key as shown in step 3, and use the **same** key every time. A different key makes stored Drive connections unreadable, so you would have to reconnect. |
| "Connect Google Drive" → Google shows `redirect_uri_mismatch` | Add `<HYPERDRIVE_PUBLIC_BASE_URL>/api/v1/storage-connections/google/callback` to the OAuth client's redirect URIs. |
| Google Drive account shows **Needs reconnect** | The grant was revoked or expired. In Google's Testing mode authorizations expire after 7 days. Click **Reconnect**. |
| Backend fails with `Dropbox is partially configured` | Set both `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`, or neither. |
| "Connect Dropbox" is disabled ("Not configured on this HyperDrive server") | Set `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` in the backend window and restart it. |
| Dropbox shows an invalid `redirect_uri` error | Add `<HYPERDRIVE_PUBLIC_BASE_URL>/api/v1/storage-connections/dropbox/callback` to the Dropbox app's Redirect URIs. |
| Dropbox connects your already-signed-in Dropbox account instead of another one | Sign out of Dropbox in the browser (or use a private window) before connecting. |
| Files says Google Drive "could not be reached" | Enable the **Google Drive API** in the Cloud project, and check network access to `www.googleapis.com`. |
| Backend fails with `Google redirect URI must be …` or `HYPERDRIVE_PUBLIC_BASE_URL must be …` | Set `HYPERDRIVE_PUBLIC_BASE_URL` to an origin such as `http://127.0.0.1:18080`. |
| Google shows `redirect_uri_mismatch` | The redirect URI in Google Cloud Console must equal `<HYPERDRIVE_PUBLIC_BASE_URL>/login/oauth2/code/google` exactly. |
| Google shows "Access blocked: app not verified / not a test user" | Add your Google account as a test user on the OAuth consent screen. |
| "Sign-in didn't complete" after choosing an account | Check the backend log (search for the correlation ID). `HYPERDRIVE_BACKEND_URL` (desktop) and `HYPERDRIVE_PUBLIC_BASE_URL` (backend) must be the same origin. |
| Overview shows "Local agent: Failed" with "Java 21 or newer wasn't found" | Install JDK 21+, or set `$env:JAVA_HOME` / `$env:HYPERDRIVE_AGENT_JAVA` in the window that runs `npm run dev`, then click **Restart agent**. |
| "The agent hasn't been built yet" | `cd agent; .\mvnw.cmd package` |
| "Another HyperDrive agent is already using this profile's agent folder" | Another HyperDrive instance (or a leftover agent) is running. See [docs/local-agent.md](docs/local-agent.md#troubleshooting). |
| `docker compose up` says port 5432 is not available | Another PostgreSQL is running locally. Set `POSTGRES_PORT=55432` in `.env` and use that port in `HYPERDRIVE_DB_URL`. |
| Backend log says `Port 18080 was already in use` | Pick another port: `$env:HYPERDRIVE_BACKEND_PORT="18081"`, and update `HYPERDRIVE_PUBLIC_BASE_URL`, `HYPERDRIVE_BACKEND_URL` and the Google redirect URI to match. |
| You must sign in after every restart | Windows encryption (DPAPI) was unavailable to Electron, so the session is memory-only by design (no plaintext fallback). |
| `npm run dev` says Electron failed to install | Delete `desktop\node_modules\electron` and run `npm ci`; corporate proxies may block the Electron download. |
| `.\mvnw.cmd` fails with a Java version error | Install JDK 21+ and point `JAVA_HOME` to it. |

## Repository layout

```
backend/    Spring Boot service: health/readiness, Google sign-in, accounts, sessions,
            Google Drive and Dropbox connections and read-only browsing
desktop/    Electron + React desktop app
agent/      Java 21 local agent: loopback API, bounded reads, encrypted cache, VFS metadata and
            read handles
vfs/        C++ WinFsp virtual drive (read-only; content through the agent)
docs/       Architecture, authentication, security, development notes, progress log
compose.yaml, .env.example
```

## License

HyperDrive is free software, licensed under the **GNU General Public License v3.0 only**
(`GPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

- **Your rights:** you may use, study, share and modify it. If you distribute modified versions,
  you must make their source available under the same license.
- **WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos**
  (<https://github.com/winfsp/winfsp>): the virtual drive links WinFsp's DLL, licensed under GPLv3
  with a FLOSS exception. The Windows installer (Batch 18) ships the **unmodified** WinFsp 2.1 MSI,
  which that exception allows for free software like HyperDrive, on condition that this notice and
  link appear in the app (Help → About HyperDrive) and its documentation (checked 2026-12-06 against
  WinFsp's `License.txt`; [ADR 0014](docs/adr/0014-windows-installer.md)). nlohmann/json (MIT) is
  used by the VFS ([vfs/README.md](vfs/README.md#third-party-components)). All notices of bundled
  components ship in the installer (`resources\licenses`).
- **Released app vs. this repository:** the planned public release is the desktop app (desktop,
  agent, virtual drive) under the same GPL-3.0-only license. The self-hosted backend stays in this
  repository under the same license but isn't part of the release
  ([ADR 0009](docs/adr/0009-release-model-c-local-only.md)). Forks that connect to Google or
  Dropbox must use their own OAuth client ids and app keys.
- **Dependencies:** they keep their own licenses. Electron, React and Vite use MIT; Spring,
  Jackson and Nimbus use Apache-2.0. Both are compatible with GPL-3.0.
