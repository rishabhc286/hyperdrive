# Progress

## Batches 20–24: update check, website, launch preparation; UI refresh; v0.1.1 (2026-12-10, not committed)

The owner asked for the remaining batches without step-by-step guidance. Everything that needs no purchase, sign-in or publishing
was done; the rest is in [launch-plan.md](launch-plan.md).

- **Batch 20, update check** ([ADR 0012](adr/0012-update-check.md)): reads `version.json` from the latest GitHub release 30 s
  after the start and daily (installed builds; can be turned off); banner, Settings → Updates; warns and never blocks below the
  minimum version. The release workflow makes the file from `tools/minimum-supported-version.txt`.
- **Batch 21, website:** `website/` (home, download, support, privacy, terms) and `tools/check-website.mjs` (in CI).
- **Batches 19, 22, 23, 24:** [launch-plan.md](launch-plan.md) (clean-PC test, domain, closed beta, Google and Dropbox
  approval texts, launch checklist).
- **v0.1.1:** versions raised; a release build now fails if the Google client ID or Dropbox app key doesn't look like one
  (the v0.1.0 mistake).
- **Fixed, wrong privacy text:** since Batch 25 HyperDrive caches Google Drive file pieces (encrypted), but Settings, Help, Verify file
  read and privacy-notes still said Google files are never saved. SECURITY.md still described the old server.
- **UI refresh** ([ui.md](ui.md)): drive panel, menu icons, switches, new colours (written before this session).
- **Checks (local):** agent `verify` 217 passed; desktop typecheck, lint and build OK, vitest 422 passed (once the PC slowed down
  about 10 times, 5–6 tests hit their 5 s limit; all passed with a 60 s limit); actionlint 0 problems; secret scan 0 findings;
  website check 0 problems, 3 open owner items. The built app ran in an empty test profile: the real GitHub answer (404, no version file yet)
  was handled quietly, and turning the check off was saved. **Not executed:** CI, the release workflow with `version.json`, the packaged app,
  a real update notice (no release has the file yet), the clean-PC test.

## Batch 25: faster video start and seek (2026-12-09, merged as PR #27, `9dd5a3c`)

Owner request: videos from H: slow to start and lagging. Approved: Dropbox seek fix, warm connections,
faster Google first answer, measurement, plus A (Google chunk caching after a later version check) and
B (read-ahead 16 → 48 MiB). Design: [ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md).

- **Agent:** aligned StreamBuffer mode for cacheable files (512 KiB blocks, no request crosses a 4 MiB
  chunk, fetch from the read's offset), partial-chunk reads, completion fills (whole chunk fetched in the
  background after 1.5 s without cache fetches, ≤ 8 queued, dropped on clear / disconnect / unmount),
  Dropbox shared buffers + 1 MiB tail prefetch, token-free connection warm-up, Google cache admission
  after `GoogleVersionCheck`. Streaming defaults 48 / 128 / 384 MiB (saved old defaults migrated).
- **Checks (local):** agent tests 217, desktop vitest 379 + typecheck + lint; fixture WinFsp checks
  24/24, 13/13, 44/44, app-compat and reliability 0 failed (**Passed with fixture only**); secret scan 0.
- **Live (2026-12-09, Passed live):** cold first picture 1.0–3.1 s from the start and 1.2–3.9 s after a
  jump on both providers; warm replays 0.9–1.3 s; VLC errors 0. Details: [performance.md](performance.md#batch-25-live-real-google-drive--dropbox-2026-12-09).
- **Not executed:** GitHub CI (runs on the pull request); the cause of ~3 s warm mid-file seeks.

## Batch 18: Windows installer and uninstall cleanup (2026-12-06, merged as PR #21, `7a36dc1`)

Owner: "go as recommended" (Q1 WinFsp 2.1.25156; Q2 per-user; Q3 uninstall asks cache / data / WinFsp
through the app's cleanup code; Q4 publisher "Rishabh Chaudhary"; Q5 electron-builder + fuses; Q6 CI
clean runner + this PC, real VM in Batch 20; Q7 installer job on every PR). Design: [ADR 0014](adr/0014-windows-installer.md).

- **Installed-app paths:** `launch-config.ts` / `vfs-config.ts` use `resources\agent`, `resources\runtime`
  (bundled Java only, never `JAVA_HOME`/`PATH`) and `resources\vfs` when packaged (`java-discovery.ts`
  `bundledJava`).
- **Installer:** `desktop/electron-builder.yml` (NSIS, per-user, fuses, signing-ready), `desktop/build/installer.nsh`
  (WinFsp detect/install/never downgrade before any file, graceful close on upgrade, optional desktop
  shortcut, uninstall questions, WinFsp removal), `desktop/scripts/installer/prepare.mjs` (jlink runtime,
  pinned WinFsp MSI, licences, build-info.json), `desktop/build/licenses/` (WinFsp licence = v2.1 tag
  copy, THIRD-PARTY-NOTICES.md).
- **Uninstall cleanup mode:** `HyperDrive.exe --hyperdrive-uninstall-cleanup [--delete-cache]`
  (`src/main/uninstall/uninstall-cleanup.ts`; reuses Batch 15 legacy cleanup + cache sweep;
  `profile.ts` `readProfileId`).
- **WinFsp licence condition:** Help → About HyperDrive (notice + repository link), installer message,
  README, docs. WinFsp-missing messages now point to the HyperDrive installer first.
- **Dependencies:** electron-builder 26.18.0 (dev, MIT); npm `overrides` `tar` 8.1.3 (High advisories in
  7.5.x via electron-builder); `npm audit`: 0 high/critical, 11 moderate (build tools).
- **CI:** `.github/workflows/installer.yml` (build + clean-runner smoke), called from `ci.yml` and
  `release.yml` (installer in the draft release; signing gate text). actionlint 0 problems.
- **Docs:** [installer.md](installer.md), [installer-checklist.md](installer-checklist.md) (I1–I13), ADR 0014,
  README, SECURITY.md, security.md (SEC-L4 fixed), ci.md, roadmap (17 merged, 18 built),
  troubleshooting, reliability-checklist R14, vfs/README.
- **Owner answers after the first report (2026-12-06):** publisher stays "Rishabh Chaudhary"; client ids
  from repository variables `HYPERDRIVE_GOOGLE_CLIENT_ID` / `HYPERDRIVE_DROPBOX_APP_KEY`; installer checks
  required only after measuring CI time (> 10–15 min → tags only); tray/auto-start out of Batch 18.
  Google needs its client secret, so (owner choice A) the secret is **embedded in release builds only**, from
  the repository **secret** `HYPERDRIVE_GOOGLE_CLIENT_SECRET`; never in the repo or a local file. Every other
  build is refused by `scripts/installer/no-google-secret.mjs` (in `prepare.mjs` and as electron-builder
  `beforePack`; tested: it refused a build made with `.env.local`; `no-google-secret.test.mjs` covers when
  it's allowed). Reasoning in ADR 0010 §5.
- **Sign-in step 13 (Dropbox revoke):** the first run only reconnected; re-run through the app API →
  Dropbox confirmed, account removed ([sign-in.md](sign-in.md#live-results)).
- **Checks:** see the Batch 18 report; installer 149.8 MiB (measured), runtime 47.4 MiB.

## Batch 17: reliability testing and user diagnostics (2026-12-06, merged as PR #20, `300dd0d`)

Owner: "go as recommended" (roadmap renumbered to the Batch 17 prompt; log design A; "safe" after a
forced kill = option A; driver blocks: message now, installer side in Batch 18; > 4 GiB by fixture +
manual; detailed logging in Settings → Advanced).

- **Found:** a Task Manager kill of the app was already safe for a healthy agent (stdin EOF; live E3c
  in Batch 11). The real gap was a **stuck** agent (security.md "Agent orphans"). Cache writes were
  already crash-safe (temp file + atomic rename + AES-GCM check). Most other cases already had tests.
- **Fixed / added:** agent `ParentWatch` + optional bootstrap `parentPid` (stop on app exit, end the
  process after 15 s if stuck; desktop sends `process.pid`); one rotating redacted log
  `%APPDATA%\HyperDrive\logs\hyperdrive.log` written by main with agent and drive lines, header
  (versions, providers, no personal data), state/account changes as provider + status only
  ([ADR 0013](adr/0013-local-diagnostics-log.md)); Help → Report a problem (**Copy log for support**,
  **Open logs folder**; renderer never sees log text); Settings → Advanced → **Detailed logging**
  (next start); WinFsp driver blocked/not started (`volume-create-failed`) now its own plain message
  `winfsp-driver-unavailable` instead of the generic "Windows didn't accept the drive".
- **Tests added:** `ParentWatchTest` (3, incl. a real separate parent process; control: fails with the
  watch disabled), `BootstrapTest` parentPid cases, `log-file.test.ts` (10: redaction, rotation,
  restart, support copy, failures, settings), `SupportLog.test.tsx` (4), Dropbox refresh refusal →
  Reconnect, agent-manager `parentPid`, vfs-manager driver-blocked mapping.
- **Docs:** [reliability-checklist.md](reliability-checklist.md) (16 cases: evidence + manual step +
  expected result), [troubleshooting.md](troubleshooting.md), ADR 0013, roadmap renumbered (17
  reliability … 24 public launch; 15/UI-1/UI-2 marked merged), local-agent, security, privacy-notes,
  cache-checklist, ADR 0011 and README batch references.
- **Checks (local):** agent `mvnw test` 196 passed (verify/package not run: the running app locks the
  jar); desktop typecheck + lint OK, vitest 369 passed (was 352), build OK; secret scan 0 findings
  (417 files incl. the new ones). **Not executed:** the real app with the new log (the dev app running
  during the batch was the old build), fixture WinFsp checks, every manual case of the checklist, CI.

## Batch UI-2: Windows integration (2026-12-03, on `batch-ui-1` with UI-1, not committed)

Owner approved (2026-12-03): window memory, title bar/background matching the theme, optional drive
turn-on at start. Main process + IPC + settings files (see [ui.md](ui.md#batch-ui-2-windows-integration-owner-approved-2026-12-03)).

- **New:** `main/window-state.ts`, `main/appearance.ts`, `main/vfs/auto-start.ts`, `shared/appearance.ts`;
  `DriveSettings` keeps `autoStart` next to the letter (older files = off); IPC channels
  `appearance:set-theme`, `vfs:get-auto-start`, `vfs:set-auto-start` (strict payload checks);
  Settings → Drive card.
- **Left out:** the see-through Mica background (a test window on this PC didn't show it behind a
  solid background; a proper check needs the real screen).
- **Checks (local):** desktop typecheck, lint, vitest 352 passed, build OK; one real start/close of
  the development app (no errors, both new files written, agent stopped). **Not executed:** auto-start
  with real accounts, the title bar colours on screen, a second monitor.

## Batch UI-1: app UI and UX (2026-12-03, in progress on `batch-ui-1`, not committed)

Owner: moved before Batch 16; Step 1 design approved with "go with your recommendations" (Home /
Accounts / Files / Settings, "Turn on / Turn off", developer screens under Settings → Advanced,
friendly plain wording, screenshot script) and theme decision A (System / Light / Dark saved in the
window's localStorage, own ink-style switch, no new dependency). Guide: [ui.md](ui.md).

- **Renderer only** (no IPC, storage, provider, cache or security change):
  - new `theme.ts`, `Problem.tsx` (Show details: own code + time only), `ConfirmPanel.tsx`;
  - Shell (skip link, focus to the page heading, drive pill, theme switch), Home (first-run steps),
    drive card, Accounts (chips, simpler Google 7-day text), Cache, Remove all, Files and Verify read
    wording; old server-era messages ("sign in again", "backend", "not implemented yet") replaced;
  - `styles.css`: light + dark tokens following Windows, rem sizes, 32 px buttons, focus ring; the page
    grows with the window (two columns on Home and Settings when wide; owner feedback: maximized looked
    like a small window).
- **Second round (owner picked A1, A2, A5, A6):** Files with icons, folders first, friendly dates,
  filter and no misleading Cache column; short toasts for done messages (`Toasts.tsx`; warnings stay
  inline); a **Help** screen (`Help.tsx`); first run marks the Drive card as the next step and says
  “You’re all set” with focus on Open. Still renderer only.
- **Shared text:** `READ_ONLY_NOTICE` in `shared/vfs.ts` (wording only).
- **Dev tool:** `desktop/scripts/ui-screenshots/` (Electron `capturePage`, fake bridge, never shipped).
- **Tests:** new `ui-states.test.tsx`, `src/main/renderer-styles.test.ts` (contrast, dark blocks,
  rem; control-tested), rewritten `App.test.tsx` / `VirtualDriveCard.test.tsx`, updated wording in
  the others.
- **Checks (local):** agent `mvnw verify` 188 passed; desktop typecheck, lint, vitest 336 passed
  (294 before), build OK; 70 screenshots (35 per theme, incl. 1920 × 1080) captured with mock data and looked at.
- **Not executed:** the real app with real accounts after the change, Narrator, the keyboard focus
  ring on screen (not capturable hidden), real Windows 125/150 % scaling (zoom used instead), a clean
  install (owner).

## Batch 15: local cache controls and cleanup, model C (2026-12-01, in review)

As ADR 0011 (no conflicts found). Details: [cache.md](cache.md#settings-location-and-cleanup-batch-15).

- **Agent:**
  - `read/DiskSpace` + `ChunkStore`: keeps 5 % of the cache drive free, 2–10 GiB (10 GiB cap: owner
    decision 2026-12-01); evicts LRU first, else `low_disk`; `cache_folder_unavailable` when the
    drive is gone. Settings and Performance show "Cache paused: low disk space".
  - Status adds `disk` and `lowDisk`.
  - Bootstrap `cacheDir` (the cache folder, chosen by the desktop).
- **Desktop:**
  - Cache in `%LOCALAPPDATA%\HyperDrive\cache` or a chosen folder (`storage/cache-folder`: rules,
    sweep).
  - Settings → File cache: usage, folder, free space, presets/custom/Off with clamping messages,
    Clear, Change folder (clear, not move), low-disk notice.
  - "Remove all accounts from this PC" (`local-data-reset`): drive, accounts, credentials, cache,
    all keys, new profile id.
  - Cleanup of the old sign-in file, old cache keys and the old Roaming cache
    (`storage/legacy-cleanup`), only for exact old formats.
- **Docs:** cache.md section, [cache-checklist.md](cache-checklist.md),
  [privacy-notes.md](privacy-notes.md), ADR 0011 notes.
- **Checks (local):**
  - agent `mvnw verify` 187 passed (173 before);
  - desktop typecheck, lint, vitest 290 passed (251 before), build OK;
  - real WinFsp with the fixture provider: agent-mount-check 13/13, content-mount-check 44/44;
  - real DPAPI key-protection-check 11/11.
- **Not executed:** the Settings screen with the live app, a real full disk, a real folder change on
  a mounted drive, Remove all with real accounts (manual checklist; needs live sign-in first).

## Batch 14: app sign-in integration, model C (2026-12-01, merged as PR #14; live connect + open passed 2026-12-01, see [sign-in.md](sign-in.md#live-results))

Owner choices before coding (all as ADR 0010 / the standing rules): 1a (include the agent's provider
listing so the app works without the backend), 2a (code exchange and DPAPI storage in the main
process), 3a (access tokens memory-only), 4a (Disconnect always purges the cache, Dropbox revoke
separate), 5a (no HyperDrive sign-in; local profile id).

- **Desktop:** new `main/accounts/`.
  - Connect: PKCE S256, per-attempt state and nonce, one-shot 127.0.0.1 listener, 5-minute timeout,
    code exchange in main, no client secret.
  - Tokens: DPAPI-wrapped refresh tokens; refresh under 5 minutes left or after a rejection;
    `invalid_grant` → *Needs reconnect* (Google 7-day Testing message).
  - Disconnect is local only; Dropbox revoke is separate.
  - `StorageManager`, `ReadCoordinator` (file browser via the agent), the credential pump and the
    virtual drive (direct mount) are rewired.
  - Removed: HyperDrive sign-in, onboarding, backend client, backend health.
- **Agent:**
  - `read/ProviderMetadata` (Google Drive / Dropbox listing and metadata, ported from the backend)
    and `vfs/MountMetadataSource`;
  - direct mounts with an account list (`/local/v1/vfs/mount` with `accounts`,
    `/local/v1/vfs/mount/accounts`);
  - `/local/v1/files/list|get` for the app's file browser;
  - the renewal poll says when to refresh.
- **Backend:** unchanged, marked unsupported (`backend/README.md`).
- **Docs:** [sign-in.md](sign-in.md) (setup and the live checklist), ADR 0010 implementation notes,
  roadmap renumbered to the owner's Batch 14 prompt.
- **Checks (local):**
  - agent 173 passed;
  - desktop typecheck, lint, vitest 251 passed (310 before; the removed sign-in, backend and
    onboarding tests went with their code), build OK.
- **Not executed:** live sign-in with Google or Dropbox (manual checklist), real-WinFsp checks of the
  direct mount.

## Batch 13: release model C, design and docs (2026-12-01, merged as PRs #11 and #13, no product code)

- Owner decision recorded: release model C, meaning no hosted server, everything on the user's
  PC, free with an optional donate link
  ([ADR 0009](adr/0009-release-model-c-local-only.md)).
- Proposed designs:
  - sign-in with loopback PKCE S256, DPAPI token storage, refresh, disconnect and revoke, with
    official-doc citations ([ADR 0010](adr/0010-local-sign-in-and-token-storage.md));
  - local cache settings, low-disk reserve and folder
    ([ADR 0011](adr/0011-local-cache-model-c.md));
  - manual update check through `version.json` on GitHub Releases
    ([ADR 0012](adr/0012-update-check.md)).
- Other docs:
  - website scope and Google/Dropbox approval requirements:
    [website-and-approvals.md](website-and-approvals.md);
  - write-support placeholder: [write-support.md](write-support.md);
  - revised [roadmap.md](roadmap.md), with batches 14–19 all **proposed**.
- Read-only code audit with file/line evidence: [batch-13-findings.md](batch-13-findings.md).
  - The backend stores no file listings or file metadata.
  - The cache limit and Clear cache exist as documented.
  - Gaps: no free-disk check, fixed cache folder in Roaming AppData.
- Not executed: no code, tests or builds were changed or run (docs only). CI on `main` for
  `8d39259…4a394a3` not read (GitHub API limit).

## Batch 12: CI/CD (2026-11-29)

- Merged to `main` with "Rebase and merge" (PR #1): `34c47b3`, `41f62e1`, `51624a4`, `e7afdb0`,
  `21d5142` (rebased from `e8116df`, `cbeff56`, `122dbb3`, `690aea8`, `419bc6f`; same patches, same
  final tree). Workflows, checks and settings: [ci.md](ci.md).
- GitHub-hosted results: CI, Security and CodeQL green on the PR and again on `main` (CI
  `46294220012`, Security `46294220083`, CodeQL `46294219995`); release dry run `v0.0.0` (run
  `46289256805`) 7/7 jobs, 7 files in `SHA256SUMS.txt`, 3 CycloneDX SBOMs, a SLSA provenance
  attestation per file matching the repo, workflow, tag, run and commit (statement checked; the Sigstore
  signature was not verified cryptographically); tag, throwaway commit and draft removed afterwards.
- CI-only failures fixed in test code (no product change): `ReadTest.perAccountConcurrencyIsBounded`
  assumed more than 3 common-pool threads (4-vCPU runner); `AgentTest` and the desktop agent smoke test
  hard-coded `0.1.0-SNAPSHOT`, which would have failed every release (found before the dry-run tag).
- Also: backend job fails on skipped tests; ShellCheck finding fixed; `dependabot.yml` and issue forms
  schema-checked locally; branch protection applied by the owner as ruleset `protect-main`;
  Dependabot started on `main` (4 update runs green, 5 update PRs opened, not reviewed in Batch 12).
- Not covered by CI (manual): live providers, mounted drive, DPAPI key protection, Electron GUI, C++
  static analysis, installer and signing (Batch 13).

## Batch 11: security hardening (2026-11-29)

- Started from `fcdb644` (clean). Noted to the owner: Batch 10.7 was already implemented and pushed
  (`364249b`) under the owner's approval, although the Batch 11 prompt listed it as a later option;
  recorded in [roadmap.md](roadmap.md), not reverted.
- Part A: `hd-empty.bin` guidance + `vfs/tests/make-hd-empty.mjs` (upload is manual: HyperDrive never
  writes to providers); 2026-11-28 Disconnect investigated: the only device session alive then was
  `8ff5e86e…` (created 11-28 12:29 UTC, ended by logout 11-29 08:30 UTC); both accounts were connected
  again 11-29 05:22 UTC; **no audit table existed** and Disconnect deletes the account row, so the
  timestamp and request can't be recovered → SEC-01.
- Part B: review of the read path, backend and Electron with file references
  ([security.md](security.md) "Batch 11 review"). Fixed: SEC-01 audit trail (`audit_events`, V5),
  SEC-02 native hardening (CFG, CET, /sdl). Low items SEC-L1…L7 documented.
- Part C: npm audit (npm 11.17.0): 0 vulnerabilities; OSV.dev querybatch (`tools/osv-check.mjs`,
  control-tested): 0 advisories in 84 Maven runtime dependencies; declared-license check
  (`tools/license-check.mjs`): 81/81 Maven runtime dependencies GPL-3.0-compatible, bundled npm code
  MIT; secret scan (`tools/secret-scan.mjs`, control-tested): 0 findings in 343 files and 16 commits.
- Part D: [SECURITY.md](../SECURITY.md) (reporting address is a placeholder for the owner) and
  [threat-model.md](threat-model.md). Decisions recorded: Google revoke manual-only (separate Drive
  project before release), 10.7 conditions ([roadmap.md](roadmap.md), [google-drive.md](google-drive.md)).
- Part E (live, with the owner): sign-out and Disconnect during reads, network loss and restore,
  Task Manager kills of the VFS, the agent and Electron, and five real apps + the preview pane all
  passed (details in [verification.md](verification.md)); the new audit trail recorded the live
  sign-out, sign-in, disconnect and reconnect. E5 (> 4 GiB on a real provider) was skipped by the owner
  (not executed live; fixture coverage only). Found: UX-L1, the drive card kept the last read issue after recovery; fixed (shown only while current, agent test).
- Part F: backend 230, agent 160 (with the UX-L1 test), desktop 310 + build, native 43, all 9 fixture mount checks, live
  SHA-256 62/62 (after adding `hd-empty.bin` to Dropbox with its desktop app); live-drive-check no longer counts VLC's PCR late-data warning as an error; PERF-1 noted (Google WAV seek 2.3–28 s).

## Batch 10.7: shared Google buffers and tail prefetch (2026-11-29)

- Approved by the user with conditions (ADR 0008). Measured before/after each change (fake provider,
  VLC real frames, provider bytes, amplification, memory); both improved and were kept.
- Google buffer sharing between open handles of one file: memory only, dropped with the last handle,
  keyed per generation/account/file/size/modified time, re-checked on every open, 60 s join window,
  ≤ 32, cleared on logout/disconnect/unmount/agent restart/credential loss. Google first frame (fake)
  8.3 → 2.9 s, seek 9.7 → 2.5 s; provider bytes 4.5 → 2.2 MiB.
- Tail prefetch (MP4 family from the listing, ≥ 8 MiB, once per open, Google ≤ 1 MiB / Dropbox one
  4 MiB chunk, 1 per file per minute and 6 per account per minute, cancelled on close, counted,
  Settings → Streaming toggle): Google index-at-end start 4.1 → 2.0 s; Dropbox start 4.9 → 3.6–4.5 s.
- Metrics added: provider responses/body bytes at the source (`provider` in `/local/v1/vfs/status`),
  read-ahead/tail bytes in the drive's provider/cache counters, sharing and tail counters; the VLC
  check prints per-run provider bytes, amplification, peak buffer and agent memory.
- Found and fixed while measuring: (1) a shared buffer must live while any handle of the file is open
  (VLC probes open/close in turn beside one long-lived handle): off→on case 6.1 → 2.8 s; (2) a tail
  block an application read from finishes into the Dropbox cache (live index-at-end 0.9 → 3.0 s regression).
- Live (one run, build before fix 2): Google first frame 7.7–11.8 → 2.5–3.2 s, seek 8.8–12.9 → 2.7–3.7 s;
  Dropbox seek 4.9–5.4 → 3.5–4.9 s; 0 VLC errors. Final build live: Google 3.0–3.5 s start / 1.9–3.9 s
  seek; Dropbox 0.7–3.2 s / 0.7–4.7 s (index-at-end start 0.7 s confirmed); paced Big Buck Bunny 0 stalls
  (one earlier Dropbox round had 19 stalls / 33 s, not reproduced).
- Tests: agent 147 → 159 (SharedGoogleBuffersTest 5, TailPrefetchTest 3, StreamBufferTest +4,
  ChunkCacheTest +1, settings route); desktop 308 → 309. All 8 real-mount checks pass on the final build.
- Watch: agent working set ~470–500 MiB after a long off→on fixture run (buffers 2–13 MiB); not
  investigated further.

## Batch 10.6: faster first frame and seek (2026-11-29)

- Goal (from the 10.5 live numbers): cut the open (~1.7–1.9 s, a backend lookup per open, VLC opens
  2–3×), Dropbox's wait for a whole 4 MiB chunk (~3 s), and Google's late read-ahead. Design:
  [ADR 0007](adr/0007-faster-open-and-first-bytes.md).
- Implemented: (1) metadata reuse at open: the backend listing now also returns
  `providerRevision`/`canDownload`; the agent reuses complete entries of this mount's listings and
  opens for 30 s (per generation/account/file; dropped on unmount, disconnect, `file_changed`,
  `not_found`, size mismatch). (2) Early answers: validated bytes are reported as they arrive (after
  all header checks) and a read is answered as soon as its bytes are there; chunk admission to the
  encrypted cache unchanged (complete + revision-proven). (3) Read-ahead starts on a read from
  offset 0 or after one tight continuation, 1 MiB window growing by 2 × consumed bytes up to 16 MiB,
  split into two parallel requests while small; foreground `too_busy` retried ≤ 2 s.
- Not implemented: tail prefetch of index-at-end videos (needs the user's approval); Google
  persistent caching (not recommended, rule kept).
- Found while measuring and fixed: read-ahead waits while the block being read has > 2 MiB to arrive;
  a chunk an application started finishes into the encrypted cache after VLC closes the handle
  (≤ 2 at a time; the next open joins it) — without it the Dropbox seek got slower (9.7 → 10.4 s, fake).
- Tests: agent 132 → 147 (StreamBufferTest +7, VfsReadServiceTest +3, ChunkCacheTest +5; listing
  parsing in BackendMetadataClientTest); backend 228 (listing assertion in MetadataGrantTest).
- Fake provider, same day 10.5 → 10.6 (VLC real frames): Dropbox start 7.1 → 4.7 s, seek 9.7 →
  6.4 s; Google start 9.2 → 8.0 s, seek 13.2 → 9.7 s.
- Live, same day, 10.5 → 10.6 (real-frame VLC, cleared cache): Dropbox 7.6 → 3.7 s (seek 9.1 →
  5.4 s), index-at-end 3.6 → 0.9 s (7.3 → 4.9 s); Google 10.9 → 7.7 s (seek 20.7 → 12.9 s),
  `final.mp4` 15.7 → 8.4 s (22.2 → 8.8 s). Live SHA-256 check on 10.6: 59/61 (the 2 known Dropbox `hd-empty.bin` test-data failures); stream-bench not re-run.
- Remaining: Google reopens (~1 s each, VLC opens 5×) need buffer sharing between handles (rule
  change, needs approval); the drive's providerBytes counter misses fetches cancelled at close after
  an early answer.
- Results: see [performance.md](performance.md) "Batch 10.6" and [verification.md](verification.md).

## Batch 10.5: streaming performance (2026-11-28)

- Measured first (live, both providers; see [performance.md](performance.md)): Google ~1 s per
  provider request × one request per 64 KiB read (0.05 MiB/s); Dropbox line rate (~1.86 MiB/s) with
  no overlap between 4 MiB chunks; the agent's own overhead 4–18 ms.
- Implemented (ADR 0006, approved rule changes A and B): memory-only per-handle buffer, bounded
  sequential read-ahead with cancellation and back-off, Settings → Streaming (on by default, off
  switch, validated bounds), Performance → Streaming buffer counters. Rule C (provider requests
  > 4 MiB) not implemented: 4 MiB already reaches the line rate.
- New tests: agent `StreamBufferTest` (11), `VfsStreamingTest` (6), settings route test; desktop
  store, IPC validation, mount hook and panel tests; fake-provider WinFsp bench
  `vfs/tests/stream-fixture-bench.mjs` (labelled fake). Live before/after in performance.md.
- Live results (cold cache, streaming off → on): Google VLC first frame 75–135 s → 11.5–20.1 s and
  playback ≈ 60 % → full speed; Google paced reader 133 → 1 stall; Google 8 MiB in 64 KiB reads
  157 s → 6.5 s; Dropbox first frame 3.7–12.6 s → 3.3–7.9 s, paced reader 5 → 0 stalls. SHA-256 of
  all test files exact on both providers with read-ahead on; cache rules unchanged (Google 0 files).
- Found on the way: the VLC "Received first picture" log marker is unreliable headless (it reported
  "no picture" for runs that were decoding); a replay of VLC's 2,587 reads was byte-exact; the video
  bench now proves frames with VLC's scene filter. Fixture provider gained `retryAfterSeconds`.
- Limitations: cold open ~1.7–1.9 s; Dropbox cold reads wait for a full 4 MiB chunk; read-ahead can
  fire on short runs around scattered reads (Dropbox: 43.5 MiB fetched for 32 KiB in the bench);
  `final.mp4` (1.93 MiB/s) exceeds the line rate; Java heap buffer is not secure memory.

## Batch 10: verification, defect fixing and reliability hardening (2026-11-27 – 2026-11-28)

Full record: [verification.md](verification.md).

### Live verification (2026-11-28, real Google Drive and Dropbox)

- Setup with the user: dedicated Google Cloud project (Testing mode, two test users), Dropbox
  development app, private env script outside the repo, non-sensitive test files with a SHA-256
  manifest.
- **Passed live:** Google sign-in + onboarding, session refresh (4 rotations), separate Drive and
  Dropbox connections, mount/unmount from the app, both account folders without personal data,
  root/nested/250-file (pagination)/Unicode listings, **SHA-256 equality of every test file read
  through the drive and of CopyFile copies, on both providers**, offset/final-partial/EOF/chunk
  boundary reads, zero-byte file (Google), read-only enforcement, Google writes no cache files,
  **Dropbox proves the revision on ranged downloads (chunks admitted to the encrypted cache)**, no
  plaintext in the cache, unmount during a read, Edge PDF, WIC image decode, Explorer zip folder,
  VLC open/seek.
- **Found live and fixed:** the agent's HTTP server cut off requests after 5 s (broke Dropbox
  credential renewal and slow reads); mounting never started the cache session (Dropbox reads were
  never cached); agent/VFS diagnostics invisible (now mirrored in development builds).
- **Measured live:** ~1.1 s per uncached provider read; Dropbox with the cache: 19 ms scattered
  reads, 2.72 MiB/s sequential; Google (uncached) stays at ~0.05 MiB/s for 64 KiB sequential reads.
- **Not executed live:** returning sign-in, logout and disconnect during reads, network loss,
  Task Manager kill (the user is checking these), > 4 GiB provider file, special-name items,
  interactive apps, 7-day reconnect.

### Baseline

Repository at `fd80840`, clean. Backend 228, agent 111, desktop 296, native 43 passed; typecheck,
lint and build clean. Batch 9 complete; nothing blocked.

### Defects found and fixed

- **Orphaned agent JVM** when `java` comes from PATH (Oracle `javapath` launcher): forced stops now
  end the owned child's process tree by PID (`taskkill /PID n /T /F`, absolute System32 path).
- **Overstated "downloaded" counters** when reads share one chunk fetch: bytes now attributed once.
- **Possible renew-ahead loop** with short-lived credentials: at most one per account per minute.

### New opt-in checks (real mount / real OS components, fixture provider)

`vfs/tests/reliability-check.mjs` (latency, throughput, amplification, memory over 5 GiB, renewal
during a long read, backend outage, network drop, retry storm, desktop process killed),
`vfs/tests/app-compat-check.mjs` (Explorer shell, zip folder, thumbnails, WIC, Edge PDF, VLC
play/seek, concurrent apps), `vfs/tests/key-protection-check.mjs` (real Electron safeStorage/DPAPI,
restart, encrypted cache hit, corrupted/truncated/missing key, plaintext scan). Shared harness in
`vfs/tests/lib/`; the fixture provider gained a test-only network switch and file-backed entries.

### Checks

| Check | Result |
| --- | --- |
| Backend `mvnw verify` | 228 passed |
| Agent tests | 114 passed (+3 regression tests: renew-ahead bound, shared-fetch attribution, long handlers in a real process) |
| Desktop typecheck, lint, build | Pass |
| Desktop Vitest | 300 passed (+2 `taskkill` argv tests, +2 cache-session-on-mount tests) |
| Native build and `hdvfs_tests` | Pass; 43 tests |
| `reliability-check.mjs` | Passed on this PC: 20/20 (fixture provider) |
| `app-compat-check.mjs` | Passed on this PC: 21/21 (synthetic files, fixture provider) |
| `key-protection-check.mjs` | **Passed live** (real DPAPI): 11/11 |
| `content-mount-check.mjs`, `agent-mount-check.mjs`, `fixture-mount-check.mjs` | Re-run after this batch's fixes: 44/44, 13/13, 24/24 |
| `npm audit` (desktop), OSV (84 Maven artifacts) | 0 known vulnerabilities; native deps not scanned |
| `live-drive-check.mjs` (real providers) | 57/61 first full pass (failures: missing Dropbox `hd-empty.bin`; VLC WAV seek > 90 s uncached); Dropbox cache evidence and VLC re-run passed after the fixes |
| Agent `AgentProcessTest` (new: long handlers not cut off) | Failed before the fix (~6 s), passes after |

## Batch 9: read-only file content through the mounted drive (2026-11-27)

### Foundation check before starting

- Repository at `416d454` (Batch 8), clean. Baseline re-run: backend 227, agent 91, desktop 284,
  native 28 tests passed; real-mount checks `fixture-mount-check.mjs` 24/24 and
  `agent-mount-check.mjs` 13/13 passed on this machine. Batch 8 was complete; nothing blocked.
- WinFsp semantics taken from the installed `winfsp.h`/`fsctl.h`, the memfs sample and the
  official `doc/` sources in the WinFsp GitHub repository (winfsp.dev itself failed TLS
  verification from this machine).

### Completed

- **Design:** [ADR 0005](adr/0005-mounted-content-reads.md) (agent-owned read handles, version
  semantics, renewal, VFS read algorithm, error mapping); [virtual-drive.md](virtual-drive.md)
  rewritten.
- **Backend:** grant-scoped `GET /api/v1/vfs/accounts/{id}/files/{fileId}` (owner-checked; id,
  provider, kind, size, modified, revision, canDownload; no name/hash/path).
- **Agent:** `vfs/VfsReadService` (OpenRead/Read/Close/Cancel contexts, `hdf_` handles hashed in
  memory, 256 per mount, generation + grant checks on every read, 45 s deadline, counters),
  `vfs/CredentialBroker` (one renewal per account and generation, bounded waits, sticky/backoff
  failures), capability routes `/local/v1/vfs/open|read|close|cancel`, admin routes
  `/local/v1/vfs/credential-requests`, `/mount/credential`, `/mount/credential-failed`.
  `ReadService` accepts an external cancel token; `CredentialRegistry` adds per-account lookup and
  retirement; HTTP pool 12 → 16. Capability `virtualDriveContent`.
- **VFS:** `core/content.*` (lazy open on first Read, close in `Close`, EOF/clamp, ≤ 4 MiB split
  straight into the WinFsp buffer, all-or-nothing, sticky permanent failures + 10 s per-file
  negative cache, 4 concurrent requests, unmount cancels), binary `PostForBinary` transport with
  strict header/length validation, content fault → NTSTATUS mapping, unmount ordering in `main.cpp`.
- **Desktop:** `VfsCredentialPump` (main process; long poll → session delegation → install for the
  same generation; stopped first on every teardown), coordinator wiring, Virtual drive card
  ("read-only virtual drive", real agent counters, safe read-issue messages), agent card copy.
- **Test-only E2E:** `FixtureAgentMain` (agent test sources), `vfs/tests/content-mount-check.mjs`,
  `vfs/tests/unbuffered-read.ps1`.

### Fixes found on the way

- **Replacing a credential cancelled reads using the old one** (Batch 6 behavior): a Verify read
  in the app would have cancelled in-flight drive reads of the same account. Replacement now lets
  those reads finish; clearing still cancels them.
- **Oversized mounted reads waited for a credential** before being rejected; validation now comes
  first (found by `VfsContentApiTest`).

### Checks

| Check | Result |
| --- | --- |
| Backend `mvnw verify` | **228 passed** (+1: file-by-id grant route) |
| Agent `mvnw verify` | **111 passed** (+ `VfsReadServiceTest` 15, `VfsContentApiTest` 4, `BackendMetadataClientTest` +1; capability test updated) |
| Desktop typecheck, lint, build | Pass |
| Desktop Vitest | **296 passed** (23 files; + credential pump 7, coordinator 4, card 1) |
| Native build (`/W4 /WX`) and `hdvfs_tests` | **Pass; 43 tests** (+15 content) |
| Real WinFsp mount, content through real agent + fixture provider (`content-mount-check.mjs`) | **Passed on this machine: 44/44** (see below) |
| `fixture-mount-check.mjs`, `agent-mount-check.mjs` (regression) | **24/24, 13/13** |
| Live Google Drive / Dropbox reads through the drive | **Not executed:** no OAuth client / Dropbox app |
| PDF viewer, video player, Office, Explorer double-click | **Not executed** (no live account; no app tested) |

Fixture evidence (`content-mount-check.mjs`, TEST-ONLY provider, not live): listing of two
accounts; 5 GiB size exact; full read and `CopyFile` of a 1,000,003-byte file match SHA-256;
cross-chunk, 25 random, final partial and EOF reads exact; reads across 2³², beyond 4 GiB and the
last bytes of a 5 GiB file exact; 6 concurrent readers exact; a 12 MiB non-cached read reached the
agent as 4 MiB pieces and matched; non-cached EOF reads return only real bytes / `ERROR_HANDLE_EOF`;
Dropbox re-read served by the agent cache with 0 provider bytes, Google re-read went to the
provider; one credential renewal per account; create/write/delete/rename/mkdir rejected; unmount
with an outstanding read finished in < 1 s and the read failed (`ECANCELED`); a remount (new
generation) reads again; killing the VFS removed the drive; killing the agent failed the
outstanding read at once and the VFS unmounted itself (`agent-unreachable`, ~37 s); no
capability, token, grant or handle in any output. Observed: copies keep `ReadOnly`; ~128 KiB of
extra agent reads per non-cached open, consistent with antivirus scanning on open.

### Remaining limitations

- Google: same-size modifications during an open read aren't detected.
- Blocking callbacks (≤ 45 s per agent read); per-read application cancellation isn't propagated.
- No application compatibility verified beyond Windows file APIs; files are shown offline.
- Disconnect unmounts the whole drive; delegated tokens are deleted locally, not revoked.
- Live provider behavior (Range/`Content-Range`, `Dropbox-API-Result` on 206) still unverified.

## Batch 8: read-only, metadata-only WinFsp virtual drive (2026-11-23)

### Foundation check before starting

- Repository at `d1cea6b` (verification checkpoint), clean.
- **Checkpoint status:** live checks still **not executed** for Google sign-in, Drive, Dropbox,
  reads and provider caching (no OAuth client or Dropbox app configured). Passed live: Windows
  `safeStorage` key protection. Everything else: mocks only.
- **Claims verified against code:** Electron/React desktop, Spring Boot backend + PostgreSQL,
  sign-in/onboarding, separate Drive/Dropbox connections, metadata browsing, supervised agent with
  authenticated loopback API, token delegation (refresh tokens stay on the backend), bounded reads,
  encrypted 4 MiB cache with conservative eligibility (Google bypassed, Dropbox `rev`-confirmed).
- **Prerequisites on this machine (nothing installed):** Windows 11 x64; VS 2022 Build Tools
  17.14 with MSVC 14.44 and bundled CMake/Ninja; Windows SDK 10.0.22621; WinFsp 2.1 (2025) runtime
  **and** Developer SDK; Docker running; Java 25 (agent targets 21).

### Completed

- **Design:** [virtual-drive.md](virtual-drive.md) and
  [ADR 0004](adr/0004-vfs-transport-and-scoped-metadata-authorization.md): loopback HTTP via
  WinHTTP behind a narrow interface (metadata only; not a decision for content), per-mount agent
  capability, short-lived backend metadata grant.
- **Backend:**
  - Flyway `V4__metadata_grants.sql`; `hdm_` grants (hash-only, 15 min, one per session, deleted
    on logout); `MetadataPrincipal` with only `METADATA_READ`.
  - `POST/DELETE /api/v1/metadata-grants` (session), `GET /api/v1/vfs/accounts` and
    `GET /api/v1/vfs/accounts/{id}/files` (grant only; owner-checked; no emails, names, hashes or
    cursors). Session tokens refused on `/api/v1/vfs/**`; grants refused everywhere else.
  - Rate-limit bucket `vfsBrowse` (600/min).
- **Agent:** `vfs/MountRegistry` (generation + hashed `hdv_` capability, memory only),
  `BackendMetadataClient` (two fixed routes, HTTP/1.1, no redirects, bounded, strict),
  `VfsMetadataService` (complete listings; 10,000 entries / 100 pages / 30 s / 4 concurrent;
  no silent truncation). Admin routes `/local/v1/vfs/mount|mount/grant|mount/revoke|status`
  (launch secret) and capability-only routes `/local/v1/vfs/session|accounts|list`.
  Capability `virtualDrive` is `true`.
- **Native VFS (`vfs/`, C++20/CMake, x64):** name mapping, snapshots and marker enumeration,
  strict agent client, WinHTTP transport, path resolution with a 30 s snapshot cache and bounded
  concurrency, read-only WinFsp volume (writes → `STATUS_MEDIA_WRITE_PROTECTED`, non-empty reads →
  `STATUS_NOT_SUPPORTED`, EOF → `STATUS_END_OF_FILE`), stdin bootstrap, JSON events, heartbeat
  self-unmount, opt-in fixture mode. nlohmann/json 3.11.3 pinned by SHA-256.
- **Desktop:** `VfsManager` (no shell/args, strict events, 30 s startup, owned-child-only kill),
  `VirtualDriveCoordinator` (grant → capability → process; renewal every 10 min; teardown on
  unmount, logout, disconnect, agent restart, renewal failure, quit), drive-letter settings (D–Z),
  IPC (`vfs.getStatus|mount|unmount|openInExplorer|setDriveLetter`), Virtual Drive card.
  Disconnect unmounts the whole drive.

### Fixes found on the way

- **Stale UI copy:** the agent card still said it "doesn't cache anything or create a drive yet"
  (wrong since Batch 7); it now states what the agent does from its capabilities.
- **Agent HTTP client:** pinned to HTTP/1.1 for backend calls (no `h2c` upgrade negotiation on
  `http://` loopback origins).
- **Test harness:** the first real-chain check used blocking fs calls in the process hosting the
  stand-in backend; it now uses async calls (the product behaved correctly: it reported
  `backend_unavailable` after its timeout).

### Checks

| Check | Result |
| --- | --- |
| Backend `mvnw verify` | **227 passed** (223 at the checkpoint + 4 grant tests; migration check updated for V4) |
| Agent `mvnw verify` | **91 passed** (+ `VfsApiTest` 5, `BackendMetadataClientTest` 3) |
| Desktop typecheck, lint, build | Pass |
| Desktop Vitest | **284 passed** (22 files), incl. the real-jar smoke test |
| Native build (`vfs\build.cmd`, `/W4 /WX`) and `hdvfs_tests` | **Pass; 28 tests** |
| Real WinFsp mount, fixture data (`fixture-mount-check.mjs`) | **Passed live on this machine: 24/24** (listing, mapped names, collisions, Unicode, exclusions, sizes, mtimes, nested + 300-entry dirs, write/create/mkdir/delete/rename rejected, non-empty read fails, zero-byte read empty, unmount, process exit, letter released) |
| Occupied drive letter (temporary `subst`) | **Passed live:** `drive-letter-in-use`, existing mapping untouched |
| Real agent jar + real VFS, normal mode, local stand-in backend (`agent-mount-check.mjs`) | **Passed live: 13/13** (capability auth, grant-only backend routes, listing, revocation → self-unmount within the heartbeat, no secrets in logs) |
| Desktop `VfsManager` (compiled) + real VFS + real agent, stand-in backend | **Passed live: 7/7** (scratch harness, not committed) |
| Live Google Drive / Dropbox through the mount | **Not executed:** no OAuth client / Dropbox app configured |
| Electron UI-driven mount with a signed-in user | **Not executed:** needs live sign-in (same blocker); covered by coordinator/card tests with mocks |
| Desktop or VFS crash cleanup | **Not executed** (designed: stdin EOF → unmount; WinFsp removes a dead process's volume) |

### Remaining limitations

- No content reads through the drive; Explorer shows files as offline/read-only.
- Shortcuts, native Google documents, files of unknown size and shared drives aren't shown.
- Metadata up to ~30 s stale; listings over 10,000 entries fail visibly.
- Callbacks block during listing fetches (bounded timeouts); no asynchronous WinFsp completion.
- Disconnect unmounts the whole drive. No auto-mount, service or installer; dev-build exe only
  (or `HYPERDRIVE_VFS_EXE`).

### Prerequisites for Batch 9 (content through the drive)

- Live verification of Batch 6–8 with real accounts (runbook: [live-verification.md](live-verification.md)).
- Decide the content transport and whether the mount capability may trigger reads (ADR 0001/0004).
- Map WinFsp `Read` onto the bounded read and cache path (Google uncached), with cancellation,
  per-open revalidation and the bounded authorization-renewal policy proposed at the checkpoint.
- Decide how Explorer previews/thumbnails should behave once content is readable.

## Verification checkpoint before Batch 8 (2026-11-23)

Not a feature batch: decisions on Disconnect and revocation, targeted fixes found by auditing, and
live verification where it was possible. Live OAuth checks are **blocked**: no Google OAuth client
or Dropbox app credentials are configured on this machine (checked by variable presence only).

### Disconnect decision (implemented)

- **"Disconnect"** stays local unlinking: delete the connection and its encrypted credentials,
  cancel its reads, clear its delegated credential in the agent, purge its cached chunks. The
  HyperDrive account, other connections and remote files are untouched. It never calls a provider
  revocation endpoint and the UI no longer implies it does.
- **"Revoke access and disconnect"** is a separate, confirmed action, **Dropbox only**
  (`POST /api/v1/accounts/{id}/revoke-and-disconnect`): one `auth/token/revoke` call, then an
  unconditional local disconnect; outcome `confirmed` / `failed` / `unknown`; manual instructions
  when not confirmed. Credentials are never kept to retry.
- **Google revocation deferred:** Google documents that revocation removes everything the account
  granted to the Cloud **project** (all its clients). HyperDrive's sign-in and Drive share one
  client by default, and several HyperDrive users can connect the same Google account, so a
  per-connection revoke isn't possible. Manual instructions (myaccount.google.com/permissions) and
  the effects are shown instead. **Needs owner approval** to implement one of:
  1. Revoke only when no other connection on this server uses the same Google account, with the
     sign-in-consent effect stated in the confirmation.
  2. Use a separate Google Cloud project for Drive, then option 1 (sign-in unaffected).
  3. Keep manual-only (current state).
- **Compliance flag:** Google's OAuth policies ask apps to revoke tokens they no longer need;
  Disconnect deletes but doesn't revoke Google tokens. Resolve before a public, verified Google
  release. Dropbox terms read contain no revoke-on-unlink requirement.

### Fixes from the audit (with regression tests)

- **Disconnect/logout race (desktop):** a credential delegation or read still in flight when the
  account was disconnected (or the user signed out) could finish afterwards and re-install a
  delegated credential in the agent. `ReadCoordinator` now has per-account and global epochs:
  late results are discarded (`cancelled`), late-installed credentials are cleared again, late
  read bytes are zeroed. Three tests; all three fail on the previous code.
- **Owed account purges survived only in memory:** a disconnect while the agent was down left
  that account's encrypted chunks on disk after an app restart. Pending purges are now persisted in
  `cache-settings.json` and retried at the next session (test).
- **Outdated setup docs:** the Dropbox app setup (and README) still listed two scopes;
  `files.content.read` is required since Batch 6. security.md still said "no content scopes".
- **Wording:** cache/security/ADR docs now distinguish deleting encrypted files (Clear cache,
  Disconnect: key kept) from deleting the key (logout only), and make no cryptographic- or
  physical-erasure claim where the key still exists.
- **Live-QA evidence:** the agent logs one sanitized line per chunk fetch (provider, 4-char rev
  prefix, chunk index, range, validated bytes, whether the response revision was absent/matching,
  admission or reason). Test proves no token, handle, file id or full rev appears.

### Verification status

| Item | Status |
| --- | --- |
| Google sign-in, onboarding, returning login | **Not executed**: no Google OAuth client configured |
| Google Drive connection, browsing, reads, Google cache bypass | **Not executed**: same blocker (mock-tested) |
| Dropbox connection, browsing, reads, revision-pinned cache path | **Not executed**: no Dropbox app (mock-tested) |
| Dropbox revoke-and-disconnect | **Passed with mocks only** (backend fake + desktop tests) |
| Permission/reconnect errors, logout/disconnect cleanup | **Passed with mocks only** |
| Real Windows `safeStorage` key creation, restart recovery, corrupt/missing/foreign key handling, no plaintext | **Passed live** (Electron 45.4.1, this machine) |
| Encrypted cache hit with the real key | **Not executed**: needs an eligible live Dropbox read |
| Cache disabled when OS protection unavailable | **Passed with mocks only** (DPAPI can't be disabled here) |

Runbook and details: [live-verification.md](live-verification.md).

**Automated checks:** agent 83 tests passed; desktop typecheck, lint, build and 255 tests passed
(including the real-jar smoke test); backend `mvnw verify` 223 tests passed (218 + 5 new
revoke/disconnect tests, Testcontainers PostgreSQL).

### Cached-access policy (as enforced today)

- A read (hit or miss) needs a signed-in session, a connected owned account, and a delegated
  credential issued by the backend; handles live at most 20 minutes and are re-issued only through
  the backend. Each diagnostic read first fetches fresh metadata through the backend (a live
  provider call for that file).
- Logout and disconnect clear the credential (cancelling reads and shared fetches), purge chunks,
  and now discard late in-flight delegations and reads. Generation counters block late
  publication.
- Not offline access. A hit doesn't prove current permission at the provider.
- **Proposed for Batch 8 (not implemented):** when WinFsp reads bypass the per-read metadata
  check, serve cached chunks only while the account's delegated credential is valid (≤ 20 min),
  and revalidate file metadata through the backend at file open and at least on that interval.
  This bounds, but doesn't eliminate, the window after a remote permission change.

## Batch 7: encrypted local 4 MiB chunk cache (2026-11-22)

### Foundation check before starting

- Repository at `15aa1cb`, clean. Baselines: agent 51 tests and desktop 226 passed; backend 218
  (unchanged from Batch 6, re-run at the end).
- **Checkpoint verified against code:**
  - Dropbox reads are request-pinned with `rev:`. However, `checkRevision` accepts a response
    **without** `Dropbox-API-Result` (revision `null`), so cache admission additionally requires
    the header's `rev` to match.
  - Google reads are unpinned.

### Completed

- **Design first:** [docs/cache.md](cache.md) and [ADR 0003](adr/0003-cache-consistency-and-key-lifecycle.md).
  The Dropbox `rev` semantics were re-checked in `files.stone` (dropbox-api-spec).
- **Agent** (`read/CacheCrypto`, `ChunkStore`, `ChunkCache`, `RangeReader`):
  - Aligned 4 MiB chunks (at most two per read); AES-256-GCM with a random nonce and the chunk
    identity in the authenticated data; HMAC-tag file names.
  - The file system is the index, with atomic temp→rename publication and startup reconciliation.
  - Budget with reservations, LRU eviction that skips pinned entries, deduplicated shared fetches
    with per-waiter cancellation, generation counters against late publication, and purge per
    user or account.
  - Eligibility: Dropbox `rev:` reads confirmed by `Dropbox-API-Result`. Google always bypasses
    with `provider_not_version_bound`.
  - Endpoints: `/local/v1/cache/status`, `/cache/session`, `/cache/session/end`, `/cache/budget`
    and `/cache/clear`. Read responses carry cache headers.
  - Capability `chunkCache` is `true`.
- **Desktop:**
  - `CacheKeyStore`: a per-user random key wrapped by `safeStorage`, with no plaintext fallback.
  - `CacheSettings`: the persisted budget, 5 GiB by default.
  - `CacheCoordinator`: single-flight key hand-off per agent instance, status re-parsing,
    budget, clear, account purge with retry, and logout purge plus key deletion.
  - Logout purge runs only for `signed-out` and `session-expired`, never for transient phases.
  - IPC `cache.getStatus` / `setBudget` / `clear` with validation.
  - UI: real metrics on Performance; size limit and confirmed Clear cache in Settings; Verify file
    read shows hit, miss or bypass, the reason, and bytes fetched or served from cache.

### Checks executed (Windows 11, Docker, JDK 25.0.5, Node 24.19.0)

- Backend `mvnw verify`: 218 tests, 0 failures (regression only; no backend changes).
- Agent `mvnw verify`: 82 tests, 0 failures, including 25 `ChunkCacheTest` and 6 `CacheApiTest`
  tests against local mock providers.
- Desktop: typecheck, lint and build exit 0. Vitest: 247 tests, 0 failures, including the real-jar
  smoke test of the cache endpoints.
- **Mutation checks:** each of these was caught by a failing test:
  - removing the generation check;
  - evicting pinned entries;
  - dropping the chunk identity from the authenticated data;
  - skipping the revision confirmation;
  - cancelling a shared fetch when the first waiter leaves.

### Defects found during this batch and fixed

- A logout racing a cached read would have thrown an internal error; it now falls back to the
  uncached path (`cache_key_unavailable`), with a test.
- The first wiring purged the cache on **any** non-signed-in auth phase. That would have wiped the
  cache and key during a transient "checking" or "backend unavailable" phase. Purge now happens
  only on a real sign-out or session expiry (`endsCacheSession`, tested).

### Requires manual verification (not executed)

- Live Dropbox and Google reads, and with them the cache. See the checklist in [cache.md](cache.md).
  The key open question is whether Dropbox returns `Dropbox-API-Result` on ranged downloads; if
  not, nothing is cached and the diagnostic says "not stored".
- DPAPI-backed key protection on a real Windows profile. Tests use a stand-in for `safeStorage`.

### Known limitations

- **Google Drive content is never cached.**
- **Hits don't contact the provider**, so access revoked moments ago isn't detected until
  disconnect or logout.
- **Deletion isn't secure erasure.**
- **Restart behavior:** counters are process-lifetime, and LRU order after a restart is
  approximate (file modification times).
- **Amplification:** an eligible miss fetches whole chunks, up to 8 MiB for one unaligned 4 MiB
  read.
- **Scope:** one active cache user at a time. Other users' leftovers are deleted at session start.

## Batch 6: provider-read delegation and bounded range reads (2026-11-22)

### Foundation check before starting

- The working tree was clean at `1157d46`. Baseline: backend 211, agent 28 and desktop 201 tests,
  all passing.

### Completed

- **Backend:** `POST /api/v1/accounts/{id}/read-credentials`.
  - Checks session, onboarding, ownership, connection status and content scope **before** any
    refresh or provider call.
  - Returns only the access token (valid at least 5 more minutes), its expiry and the Dropbox root
    namespace.
  - `no-store`, a per-user rate limit (30 per minute) and a token-free audit log line.
- **Scopes and listings:**
  - Dropbox consent now requests `files.content.read`. Older grants report
    `contentReadGranted=false`, which gives 409 `content_permission_missing` on delegation.
  - Drive listings carry `headRevisionId` and `md5Checksum`.
- **Agent:**
  - Endpoints: `POST /local/v1/credentials`, `/credentials/clear` and `/reads`.
  - An in-memory credential registry: ≤ 32 credentials, one per account, ≤ 20 min retention,
    never past provider expiry.
  - A bounded read service: ≤ 4 MiB, overflow-safe, EOF and zero-byte reads answered without a
    provider call, 8 global and 4 per-account concurrent reads.
  - Provider reader: fixed endpoints, no redirects, identity encoding (compressed bodies
    rejected), exact `Content-Range` and length validation, a controlled ignored-Range rule,
    classified errors and bounded retries.
  - Capabilities `providerReads` and `rangeReads` are `true`. Credentials are cleared on shutdown.
- **Desktop:**
  - `ReadCoordinator`: delegation, handles bound to the agent `instanceId`, single-flight renewals,
    one re-delegation, clear-or-restart on disconnect and sign-out, and a main-process SHA-256 with
    the buffer zeroed afterwards.
  - IPC `storage.verifyFileRead` with strict validation.
  - UI: a **Verify file read** panel, a Cloud Accounts note and Reconnect for a missing content
    permission, and accurate agent-card text.
  - `HYPERDRIVE_BACKEND_URL` must be https unless it is loopback.
- **Docs:** ADR 0002 (ADR 0001 now links to it), a read-contract section in local-agent.md,
  security, the architecture matrix, Google Drive and Dropbox content-read sections with live
  checklists, README and `.env.example`.

### Checks executed (Windows 11, Docker, JDK 25.0.5, Node 24.19.0)

- Backend `mvnw verify`: 218 tests, 0 failures (Testcontainers PostgreSQL 18).
- Agent `mvnw verify`: 51 tests, 0 failures (local mock Google and Dropbox servers).
- Desktop: typecheck, lint and build exit 0. Vitest: 226 tests, 0 failures, including the
  real-jar smoke test of the credential and read endpoints.
- Mutation checks: removing buffer zeroing, removing single-flight renewal, and accepting an
  ignored Range for a partial request were each caught by a failing test.

### Defects found during this batch and fixed

- Provider timeouts were reported as `unavailable`; they're now `timeout`.
- The agent worker pool never grew past 2 threads: `ThreadPoolExecutor` only grows when its
  queue is full. That silently serialized reads, so the core size is now 12.
- The docs claimed compressed bodies were rejected before the code did. A `Content-Encoding`
  check and a test now back the claim.

### Requires manual verification (not executed)

- Live Google Drive and Dropbox reads: see the "Content reads" checklists in google-drive.md
  and dropbox.md. Range, redirect and error-body behavior has been tested only against mocks.

### Known limitations

- **Account-wide tokens:** delegated tokens are account-wide at the provider, and clearing the
  agent doesn't revoke them (ADR 0002).
- **No pinning on Google:** Google reads aren't revision-pinned. No read is marked cache-safe.
- **Loopback transport:** the read contract runs over loopback HTTP and isn't the final VFS
  transport.

## License added (2026-11-22)

- **License file:** added `LICENSE` with the official GPL-3.0 text from
  <https://www.gnu.org/licenses/gpl-3.0.txt> (35,149 bytes, SHA-256
  `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`).
- **Consistency:** the project license is `GPL-3.0-only`, matching `desktop/package.json`,
  `backend/pom.xml` and `agent/pom.xml`. The README's License section is updated.
- **Batch 1 limitation resolved:** the Batch 1 note "no `LICENSE` file" below is now resolved.

## Batch 5: local agent process, authenticated loopback API, Electron lifecycle (2026-11-22)

### Foundation check before starting

- **Batch 4 re-verified unchanged:** commit `eb4f537`, backend `mvnw verify` 211 tests with
  0 skipped; desktop `npm run check` 167 tests.
- **Starting point:** `agent/` held only a README. There was no existing local transport,
  including gRPC, to reuse.

### Completed

- **Agent** (`agent/`, Java 21, an independent Maven project with its own wrapper):
  - Plain Java on the JDK HTTP server plus Jackson. The Spring Boot parent is used only for
    dependency versions and the runnable jar `agent/target/hyperdrive-agent.jar`. No database,
    Redis or backend dependency.
  - Stdin bootstrap: at most 8 KiB, exactly protocol 1, required fields only, a 10 s timeout,
    fail closed, and the input is never echoed.
  - Exclusive `agent.lock` in `<userData>/agent`.
  - API bound to `127.0.0.1` on an OS-assigned port. Every request needs the bearer secret
    (constant-time), the exact `Host`, and no `Origin`. GET only, no bodies or queries.
  - Endpoints `/local/v1/health` and `/local/v1/status`, with truthful capabilities: all
    `false`.
  - One-line stdout handshake (`ready`/`error`); logs to stderr with secret redaction.
  - Stdin is the parent-lifetime channel: a `shutdown` message, or EOF, gives a graceful exit.
- **Desktop main process:**
  - `AgentManager` owns one child process: `spawn` with `shell:false`, a 256-bit secret per
    launch sent over stdin only, and deduplicated start and restart.
  - Handshake checks: schema, protocol, port range, and no child-supplied host or URL.
    **Authenticated health** is required before Ready, with startup and request timeouts.
  - Bounded stdout before the handshake (4 KiB) and a bounded, redacted stderr ring buffer.
  - States stopped, starting, ready, stopping, failed and restarting. Automatic restart after an
    unexpected exit up to 2 times in 10 minutes; failed starts aren't retried automatically.
  - Graceful stop on quit, then a kill of **only the owned child**.
  - Java discovery: `HYPERDRIVE_AGENT_JAVA`, then `JAVA_HOME`, then `PATH`, with a
    `java -version` check for 21 or newer. The jar comes from `HYPERDRIVE_AGENT_JAR` or the
    development default; a packaged app reports `not-packaged`.
- **IPC and preload:** `agent.getStatus()`, `agent.restart()` and `agent.onStatusChange()`
  (unsubscribe on unmount), with validated sender and frame and no arguments. No port, secret,
  path or spawn parameter is exposed.
- **UI:**
  - The Overview **Local agent** card shows state, version, uptime, an actionable error and
    Restart (disabled while pending). It says plainly that Ready doesn't mean connected, cached,
    streaming or mounted.
  - Settings lists the backend, local agent and virtual drive separately.
  - Cloud browsing doesn't depend on the agent.
- **Docs:**
  - New: [local-agent.md](local-agent.md) (design note, threat model, troubleshooting) and
    [ADR 0001](adr/0001-local-agent-transport-and-content-boundary.md) (transport and the
    future content-transfer boundary).
  - Rewritten: `agent/README.md`.
  - Updated: README, architecture, development, security and `.env.example`.

### Foundation changes (separate from new features)

- **Repository:** `.gitignore` now ignores `agent/target/`.
- **Shared types:** `HyperdriveApi` gained `agent`, and the test mock bridge gained an agent
  double.
- **Overview card:** the agent card uses `aria-live` rather than `role="status"`, so existing
  tests that find the backend indicator by its `status` role stay unambiguous.

### Defects found during this batch and fixed

- **Agent version showed "unknown":** the Spring Boot parent filters resources with `@…@`, not
  `${…}`. It was found by running the real jar, and a test now pins the version.
- **Restart test timing:** the auto-restart test checked state before the exit was processed.
  It now waits for each spawn.

### Checks executed (Windows 11, JDK 25.0.5, Node 24.19.0)

| Check | Command | Result |
| --- | --- | --- |
| Agent unit + real-process tests, jar | `cd agent; .\mvnw.cmd verify` | **Passed**: 28 tests (bootstrap validation, auth, Host/Origin, loopback binding, lock, shutdown and EOF, a real separate JVM process) |
| Desktop type check / lint | `npm run typecheck`, `npm run lint` | **Passed** |
| Desktop tests | `npm test` | **Passed**: 201 tests in 15 files, including the **real agent smoke test** (production `AgentManager`, real Java and real jar) |
| Desktop build | `npm run build` | **Passed**; no token-format strings in the renderer bundle |
| Backend regression | `cd backend; .\mvnw.cmd verify` | **Passed**: 211 tests, 0 skipped (no backend code changed) |
| Real Electron window (built app, read over CDP) | `electron.exe .` | **Passed** (details below) |
| Abrupt Electron kill | `Stop-Process` on the Electron PID started for the test | **Passed**: the agent exited by itself about 1 s later (stdin EOF) |

Real Electron window check:
- **Status:** the agent reached **ready** through the real bridge (version `0.1.0-SNAPSHOT`,
  all capabilities `false`).
- **Bridge:** exposes only `getStatus`, `restart` and `onStatusChange`.
- **Renderer:** a direct `fetch` from the renderer is blocked by the CSP.
- **Restart:** returned ready again.
- **Process:** one `java.exe` child of `electron.exe`, with arguments only `-jar <jar path>`
  (no secret), listening only on `127.0.0.1`.
- **Quit:** closing the window left **0** agent processes and **0** Electron processes, and the
  port was closed.

Mutation checks; each was caught and reverted:
- Agent auth bypassed.
- `Host` check removed.
- Protocol-version check removed.
- Parent EOF ignored.
- Desktop health check skipped.
- Restart budget removed.

### Requires manual verification (not executed)

- **Signed-in Overview card:** the card was not viewed in a signed-in real window. Signing in
  needs Google credentials, and the card lives in the signed-in shell; it's covered by jsdom
  tests. Status, restart and quit were verified in the real app through the bridge.
- **Other machines:** only this machine was tested, with a single JDK 25. The real
  Java-not-found and Java-older-than-21 paths were tested with doubles only.
- **Packaging:** packaged-app behavior (`not-packaged`), installers and a bundled JRE don't
  exist yet.

### Known limitations

- **Hung agent after a desktop crash:** an agent that hangs without reading stdin after Electron
  has died isn't cleaned up. There's no Windows Job Object yet.
- **Development Java:** development needs a JDK 21+ on the machine. That isn't the intended
  end-user requirement; a bundled runtime is installer work.
- **Same-user malware:** loopback plus the secret doesn't protect against malware already running
  as the same Windows user.
- **Status plane only:** there's no data plane. Provider reads, delegation, caching and the VFS
  transport are open decisions (ADR 0001).

### Suggested prerequisites for the next batch

- **Content-transfer design:** decide it before writing any read path. That means short-lived
  access-token delegation from the backend, or another explicit design. The agent ↔ backend
  authentication is bound to the device session.
- **Dropbox content scope:** plan the `files.content.read` reconnect for Dropbox.
- **Live provider checklists:** run both, since content reads build on real provider behavior.

## Batch 4: Dropbox connection, read-only Dropbox browsing, unified storage view (2026-11-22)

### Foundation check before starting

- **Batch 3 re-verified unchanged:** commit `c43b02f`, `mvnw verify` gave 176 tests, 0 skipped;
  `npm run check` passed with 156 tests.
- **Prerequisites:** sign-in, onboarding, Google Drive connection and browsing are all present,
  so none was missing.
- **Dropbox docs:** read on 2026-11-22 (OAuth guide, endpoint reference, team-files and developer
  guides). Points they left unclear and that HyperDrive therefore doesn't rely on:
  - PKCE together with a client secret.
  - OIDC scopes.
  - Whether `list_folder` accepts `id:` paths.

### Completed

- **Dropbox consent flow:**
  - `POST /api/v1/storage-connections/dropbox/transactions`, with its own callback.
  - Scopes `account_info.read files.metadata.read` and `token_access_type=offline`. No PKCE: it's
    explicitly stripped, and a test checks that.
  - HTTP Basic client authentication.
  - Identity comes from `users/get_current_account`, and `account_id` must equal the token
    response's.
  - The root is `root_info.root_namespace_id`, with `user` and `team` supported. Reconnecting
    updates the existing row.
- **Optional provider:** without `DROPBOX_APP_KEY`/`SECRET` the backend still starts and
  `GET /api/v1/storage-connections/providers` reports Dropbox as unavailable. A partial
  configuration fails startup.
- **Dropbox adapter** (raw HTTP, documented fields only):
  - `list_folder` and `list_folder/continue` stay separate calls; `get_metadata` by `id:`.
  - Every files call pins `Dropbox-API-Path-Root` to the account's root namespace.
  - Errors are classified: 401 auth vs. `missing_scope`, 403, 409 `not_found`/`reset`, 422 root,
    429 with Retry-After, 5xx. Provider text is never echoed.
- **Provider abstraction refactor:**
  - `StorageOAuth` (shared Spring Security OAuth plumbing) with `GoogleStorageOAuth` extending it.
  - One `ConnectionCompleter` per provider.
  - `ProviderHttp` for shared retries; `FileBrowser` takes an `AccountRoot`.
  - `ProviderFile` gains `directoryLocator`, `providerRevision`, `contentHash` and
    `contentHashAlgorithm`; `ProviderIdentity` is shared.
  - The credential store refreshes with each provider's own OAuth client.
- **Continuations:** provider cursors are wrapped into AES-GCM continuations bound to account,
  provider and directory (`ContinuationCodec`). The listing API now uses
  `?directory=&continuation=` and returns `{ items, continuation }`.
- **Desktop:**
  - `beginConnection({ provider })` and `listProviders()`. The authorize URL must match the
    requested provider. Validated IPC accepts provider-specific locators.
  - Cloud Accounts: Google Drive and Dropbox connect actions with locally drawn icons, "not
    configured" state, per-provider failure messages, reconnect and duplicate handling,
    "(team space)" label, and a per-provider disconnect confirmation with revoke hints.
  - Files:
    - The **All storage** virtual root lists accounts; it's never sent to a provider.
    - Location selector, breadcrumbs from All storage, one table for both providers, a Cache
      column reading "Not cached", and "Virtual drive not implemented yet".
    - Pagination state is keyed per account and folder.
    - Stale responses are dropped, and a disconnected account falls back to All storage.
- **Database:** Flyway `V3__dropbox.sql`:
  - Allows the `DROPBOX` provider, and adds typed `root_namespace_id` and `root_type` columns.
  - Each provider must have its own kind of root.
  - The PKCE verifier is now required only for Google attempts.
- **Docs:**
  - New: [dropbox.md](dropbox.md).
  - Provider support matrix in [architecture.md](architecture.md#provider-support-matrix).
  - Updated: README, development, security, google-drive (API parameter rename),
    authentication pointer and `.env.example`.

### Foundation changes (separate from new features)

- **API rename (breaking for old desktop builds):** the listing API changed from
  `parentId`/`pageToken` → `{items, nextPageToken}` to `directory`/`continuation` →
  `{items, continuation}`. Drive's `nextPageToken` is now wrapped like Dropbox's cursor. The
  desktop was updated in the same batch.
- **New DTO fields:** the account DTO gained `rootType` and the transaction status gained
  `provider`. The exact-fields test was updated.
- **Shared transport:** the Drive adapter moved onto the shared `ProviderHttp` (behavior
  unchanged; all Drive tests pass).
- **Updated tests:** the migration test now expects V1–V3. The old "Connect Dropbox stays
  disabled" test was replaced, because Dropbox is now available.
- **Wording:** the Overview text changed to "Virtual drive not implemented yet".

### Defects found during this batch and fixed

- **Unwanted PKCE:** Spring Security 7's authorization-request resolver added PKCE to the
  Dropbox request even though none was configured. The authorization-parameter test caught it,
  and it's now stripped explicitly.
- **Weak stale-response test:** the renderer test passed even with the sequence guard removed,
  because the listing key also hid stale data. Without the guard, a late response blanks the
  current listing. The test now also asserts the current listing survives, and the mutation is
  caught.
- **Non-deterministic header:** the `Dropbox-API-Path-Root` JSON was built with `Map.of`, whose key
  order varies between JVM runs. A later full run showed it (the JSON meant the same thing). It
  now uses a fixed order matching Dropbox's documented form.

### Checks executed (Windows 11, Docker 29.7.2, JDK 25.0.5, Node 24.19.0)

| Check | Command | Result |
| --- | --- | --- |
| Backend unit + integration tests | `.\mvnw.cmd verify` | **Passed**: 211 tests, 0 failures, **0 skipped** (PostgreSQL 18 via Testcontainers; fake Google + fake Dropbox) |
| Google regression (sign-in, onboarding, sessions, Drive connect/browse) | included above | **Passed**, all Batch 2/3 suites unchanged in behavior |
| Desktop type check / lint | `npm run typecheck`, `npm run lint` | **Passed** |
| Desktop tests | `npm test` | **Passed**: 167 tests in 12 files |
| Desktop build | `npm run build` | **Passed**; no token-format strings in the renderer bundle |
| Migration on Compose PostgreSQL 18 | Backend start with `auth` profile | **Passed**: V3 applied (history 1, 2, 3) |
| Partial Dropbox config | Start with only `DROPBOX_APP_KEY` | **Fails fast**: "Dropbox is partially configured…" |
| Real Dropbox authorize URL | Running backend, placeholder app key, temporary local user (deleted afterwards) | **Passed** (details below) |
| Logs | grep test and manual-run logs for tokens, tickets, emails, file names, the app secret | **None found** |

Real Dropbox authorize URL check:
- **Providers endpoint:** reported both providers as available.
- **Transaction:** create returned **201** with `no-store`.
- **Redirect:** the ticket URL redirected (302) to `https://www.dropbox.com/oauth2/authorize` with
  exactly `response_type=code`, `client_id`, `scope=account_info.read files.metadata.read`,
  `state`, the Dropbox callback as `redirect_uri`, and `token_access_type=offline`. There was no
  PKCE and no nonce.
- **Cookie:** path `/api/v1/storage-connections/dropbox`, `HttpOnly; SameSite=Lax`.
- **Rejected as intended:** reusing the ticket (400), a forged callback (400) and an
  unauthenticated create (401).

Mutation checks confirm the tests can fail; each mutation was reverted:
- Continuation not bound to the account.
- Dropbox `account_id` check removed.
- `Dropbox-API-Path-Root` header dropped.
- Callback not bound to its provider.
- Ownership filter removed.
- Renderer stale-response guard removed, caught after the test was strengthened.

### Requires manual verification (not executed)

- **Live Dropbox:** no Dropbox app credentials were available. This covers consent, real
  listings and pagination, Paper/cloud docs, refresh after expiry, revocation in Dropbox, a
  second account, and a team-space account. Follow the
  [Dropbox manual verification](dropbox.md#manual-verification-requires-a-dropbox-app).
- **Live Google:** still pending from Batches 2–3 (no OAuth client).
- **Electron window:** the new Files and Cloud Accounts pages were not viewed in a real Electron
  window; they're covered by jsdom tests only.

### Known limitations

- **Revocation:** Dropbox revocation (`auth/token/revoke`) is not called on disconnect;
  disconnect removes local credentials only.
- **Team spaces:** handled per the docs (path root header) but untested on a real Business
  account. Admin and team-token features are unsupported.
- **Second Dropbox account:** needs signing out of Dropbox in the browser first (no account
  chooser parameter is used).
- **Content scope deferred:** `files.content.read` isn't requested yet, so streaming will
  require a reconnect.
- **App status:** Dropbox development mode (your account only, or up to 500 enabled users),
  with no production approval.
- **Still not implemented:** downloads, streaming, caching, writes, mounting and OneDrive.

### Suggested prerequisites for the next batch

- **Live checks:** run both providers' manual checklists with real credentials first; the next
  batch builds on real provider behavior.
- **Credential location:** decide where provider credentials live once the local agent streams
  content. They're backend-only today.
- **Content scopes:** plan incremental consent — `files.content.read` for Dropbox (Drive's
  `drive.readonly` already covers content).

## Batch 3: Google Drive connection, encrypted credentials, read-only browsing (2026-11-22)

### Foundation check before starting

- **Batch 2 re-verified unchanged:** `mvnw verify` gave 111 tests, 0 skipped; desktop
  typecheck, lint and 110 tests passed.
- **Blockers:** none found, so nothing in the sign-in/onboarding foundation had to be fixed.

### Completed

- **Separate Google Drive consent:**
  - Its own Spring client registration (`google-drive`), callback, scopes
    (`openid email profile drive.readonly`), `access_type=offline` and
    `prompt=select_account consent`.
  - It can connect a Google account different from the sign-in account. It never creates or
    changes a HyperDrive login.
- **Connection transactions:**
  - Bound to the user, device session, provider and expiry. The browser leg uses a one-time
    hashed ticket.
  - Hashed OAuth state and a browser-binding cookie, PKCE with an encrypted verifier, and an
    atomic single-use callback.
  - Cancel, supersede and expire. Status and cancel are visible only to the owner.
- **Validation:**
  - Code exchange uses Spring's token client; the ID token is checked by Spring's
    `OidcIdTokenValidator` plus a nonce check.
  - The connection fails if the Drive scope wasn't granted.
  - My Drive's root ID is resolved through `files.get('root')`.
- **Credentials:** AES-256-GCM encryption (JDK) with a key from `HYPERDRIVE_CREDENTIAL_KEY`,
  a key version and previous keys for rotation. Startup fails when the key is missing or
  malformed.
- **Refresh:** server-side, serialized per account with a row lock, and keeps the old refresh
  token when Google omits a new one. `invalid_grant` gives `NEEDS_RECONNECT` without erasing
  credentials. One refresh-and-retry on a 401.
- **Provider abstraction:** `FileBrowser` plus application-owned `ProviderFile`
  (FILE / FOLDER / SHORTCUT / PROVIDER_DOCUMENT). The Google Drive v3 adapter has explicit
  `fields`, `trashed = false`, query escaping, bounded retries with backoff and Retry-After, and
  classified 403s.
- **API:** `/api/v1/storage-connections/...` and `/api/v1/accounts[/{id}[/files[/{fileId}]]]`,
  with ownership checked before any provider call, page size bounded to 200, and sanitized
  error codes. Rate limits for the new endpoints.
- **Disconnect:** deletes the link and credentials only. No Google revocation; the docs explain
  why.
- **Desktop:**
  - A `StorageManager` in the main process: validated authorize URL, polls only its own
    attempts, aborts that account's requests on disconnect, strict response parsers.
  - Validated storage IPC and a narrow `window.hyperdrive.storage` bridge.
  - **Cloud Accounts** page: connect, waiting with Cancel (server-side), and
    failed/cancelled/expired/"stopped waiting" states. It shows the real account identity,
    Needs-reconnect with Reconnect, and Disconnect with confirmation. Dropbox stays disabled.
  - **Files** page: an account selector, breadcrumbs, folder open, Load more, Refresh, and
    loading/empty/error/reconnect states. Type, size (only when known) and modified columns,
    an honest "nothing is cached" note, explanations for unsupported opens, and stale-response
    protection.
- **Database:** Flyway `V2__storage_connections.sql` with `connected_accounts`,
  `provider_credentials` and `storage_connection_transactions`.
- **Docs:**
  - New: [google-drive.md](google-drive.md).
  - Updated: README, architecture, development, security, authentication (pointer) and
    `.env.example`.

### Foundation changes (separate from new features)

- **Browser pages:** `BrowserPages` is now public and HTML-escapes its title and message. A
  sign-in test assertion was updated for the escaped apostrophe (`can&#39;t`).
- **Errors:** `ApiException` can carry `Retry-After`, which the handler sends as a header.
- **Desktop session helper:** `AuthManager.withAccessToken` is now public, so the main-process
  storage code reuses the session, refresh and 401 handling. `SessionExpiredError` is exported.
- **Updated tests:** Batch 1/2 renderer assertions that expected Connect Google Drive to be
  disabled, and the old Settings wording, were updated deliberately. The migration test now
  expects V1 + V2.

### Defects found during this batch and fixed

- **PostgreSQL regex limit:** the first migration draft used the regex `{1,256}`, but
  PostgreSQL caps repetition counts at 255. Every connection insert failed, which the
  integration tests caught. The CHECK now uses `+` plus the column length.
- **Flaky renderer test:** the connection-flow test was timing-dependent with 5 ms polling and
  failed once in a full run. It now completes the attempt only after asserting the waiting
  state; it then passed 3 isolated runs and the full suite.

### Checks executed (Windows 11, Docker 29.7.2, JDK 25.0.5, Node 24.19.0)

| Check | Command | Result |
| --- | --- | --- |
| Backend unit + integration tests | `.\mvnw.cmd verify` | **Passed**: 176 tests, 0 failures, **0 skipped** (PostgreSQL 18 via Testcontainers) |
| Desktop type check / lint | `npm run typecheck`, `npm run lint` | **Passed** |
| Desktop tests | `npm test` | **Passed**: 156 tests in 12 files |
| Desktop build | `npm run build` | **Passed**; no token-format strings in the renderer bundle |
| Migration on Compose PostgreSQL 18 | Backend start with `auth` profile | **Passed**: V2 applied; a later start was "up to date" |
| Missing credential key | Start with `auth` profile and no `HYPERDRIVE_CREDENTIAL_KEY` | **Fails fast**: "HYPERDRIVE_CREDENTIAL_KEY is not set…" |
| Real Google consent URL | Running backend, temporary local test user (deleted afterwards), placeholder client ID | **Passed** (details below) |
| Logs | grep test and manual-run logs for tokens, tickets, emails, file names | **None found** |

Real Google consent URL check:
- The create call returned **201** with `Cache-Control: no-store`.
- The ticket URL redirected (302) to `accounts.google.com/o/oauth2/v2/auth` with scope
  `openid email profile …/drive.readonly`, the storage callback as redirect URI,
  `access_type=offline`, `prompt=select_account consent`, S256 PKCE, state and nonce.
- The binding cookie was `HttpOnly; SameSite=Lax` and path-scoped.
- Rejected as intended: reusing the ticket (400), a forged callback (400) and an
  unauthenticated create (401).

Mutation checks confirm the tests can fail. Each mutation was reverted:
- Ownership filter removed → the cross-user test failed.
- Old refresh token not kept on reconnect → the reconnect test failed.
- Callback replay allowed → the replay test failed.
- Refresh not serialized → the concurrency test failed.
- Renderer stale-response guard removed → the stale-folder test failed.

### Requires manual verification (not executed)

- **Live Google Drive connection and real Drive browsing:** no real OAuth client was available.
  This covers consent with a different Google account, real listings and pagination, native
  documents and shortcuts, token refresh after an hour, and revocation at Google. Follow the
  [manual QA](google-drive.md#manual-qa-requires-real-google-credentials).
- **Electron with the new pages:** the Cloud Accounts and Files pages were not viewed in a real
  Electron window, because that needs a real signed-in session. They are covered by jsdom
  tests only.
- **Google's live behavior:** whether Google returns `scope` and a refresh token exactly as
  assumed on repeat consent, and the Testing-mode 7-day expiry.

### Known limitations

- **Restricted scope:** `drive.readonly` is restricted. The app is unverified with no CASA
  assessment, and Testing mode allows at most 100 test users with a 7-day authorization expiry.
  Not fit for public distribution.
- **Forwarded connection link:** a forwarded authorize link (2-minute ticket) could connect a
  victim's Drive to the sender's HyperDrive account if the victim approves consent. Mitigation
  (loopback confirmation) is not implemented; see [security.md](security.md).
- **Browsing scope:** My Drive only. No Shared drives, "Shared with me", search, opening,
  export, shortcut resolution, downloads, caching or Dropbox.
- **Disconnect:** does not revoke the Google grant; the user removes access at Google.
- **Single instance:** rate limits are in memory. Refresh serialization *is* safe across
  instances (row lock).
- **Key rotation:** lazy only (re-encrypts on refresh or reconnect); there is no bulk tool.
- **Refresh-token limit:** Google keeps 100 refresh tokens per account per client, and older
  connections can be invalidated silently.

### Next suggested batch

Dropbox through the same `FileBrowser` abstraction, or the local agent's first read path (4 MiB
range reads for one Drive file). Decide first where provider credentials should live once the
agent streams content.

## Batch 2: Google sign-in, accounts, onboarding, desktop sessions (2026-11-21)

### Completed

- **Backend** (`SPRING_PROFILES_ACTIVE=auth`; the default stays health-only):
  - Google sign-in via Spring Security OAuth2 Client (`openid profile email` only), with a
    desktop loopback + PKCE handoff.
  - Automatic account creation keyed on OIDC issuer + subject.
  - Username onboarding: rules, reserved names, case-insensitive uniqueness, a database
    constraint for races, and an onboarding gate.
  - Opaque access and refresh tokens, stored hashed, with atomic rotation, replay → family
    revocation, and logout.
  - Readiness endpoint, correlation IDs, sanitized problem responses, in-memory rate limits, an
    expired-data cleanup job, and fail-fast startup checks.
  - Flyway migration `V1__authentication.sql`.
- **Desktop:**
  - `AuthManager` in the main process: loopback listener, PKCE, sign-in orchestration with cancel
    and timeout, single-flight refresh, and sign-out that always clears local credentials.
  - `safeStorage` token store with no plaintext fallback.
  - A narrow preload `auth` API and validated IPC.
  - React screens for all 8 states: checking, signed out, browser sign-in in progress,
    cancelled/failed, onboarding, signed in, session expired, unavailable/not configured.
- **Docs:** `authentication.md` (flow, endpoints, schema, Google Console setup, manual QA),
  `security.md`, and updates to README, architecture, development and `.env.example`.

### Foundation fixes and changes (separate from new features)

- **Deny-by-default security:** with Spring Security on the classpath, unknown paths and wrong
  methods now return **403** instead of 404/405. The Batch 1 tests were updated deliberately.
- **Slice test:** `HealthControllerTest` (`@WebMvcTest`) now imports the health-only security
  configuration.
- **Desktop tooling:** ESLint now allows `_`-prefixed unused arguments, and allows non-null
  assertions in test files only.
- **No Batch 1 defects found:** all Batch 1 checks passed before any changes.

### Defect found during manual verification, then fixed

- **Placeholder taken literally:** with `SPRING_PROFILES_ACTIVE=auth` but **no**
  `GOOGLE_CLIENT_ID`, the backend started and reported READY. Spring kept the literal
  `${GOOGLE_CLIENT_ID}` text as the client ID.
- **Fix:** required variables now default to empty, and `AuthStartupCheck` rejects blank or
  unresolved values and a mismatched redirect URI.
- **Re-verified:** startup now fails with
  `Client id of registration 'google' must not be empty`. Unit tests were added.

### Checks executed (Windows 11, Docker 29.7.2, JDK 25.0.5, Node 24.19.0)

| Check | Command | Result |
| --- | --- | --- |
| Backend unit + integration tests | `.\mvnw.cmd verify` | **Passed**: 111 tests, 0 failures, **0 skipped** (Docker running; PostgreSQL 18 via Testcontainers) |
| Desktop type check / lint | `npm run typecheck`, `npm run lint` | **Passed** (0 errors / 0 problems) |
| Desktop tests | `npm test` | **Passed**: 110 tests in 9 files |
| Desktop build | `npm run build` | **Passed**; no token-format strings in the renderer bundle |
| Migration on Compose PostgreSQL 18 | Backend start with `auth` profile against `docker compose up -d postgres` | **Passed**: V1 applied, all 6 tables present, later start "up to date" |
| Compose PostgreSQL health check | `docker compose up -d postgres` | **Passed**: became `healthy` (first time executed) |
| Missing Google config | Start with `auth` profile and no `GOOGLE_*` | **Fails fast** as intended (after the fix above) |
| Real Google authorization request | `GET /authorize/{id}` with a placeholder client ID | **Passed**: 302 to `accounts.google.com/o/oauth2/v2/auth`, scopes exactly `openid profile email`, state + nonce + S256 PKCE, cookie `HttpOnly; SameSite=Lax` |
| Electron, auth-enabled backend | Built app read over CDP | **Passed** (details below) |
| Electron, health-only backend | Built app read over CDP | **Passed**: "Sign-in isn't enabled" |
| Electron, backend stopped | Built app read over CDP | **Passed**: "Can't reach HyperDrive" with Try again |

Electron with the auth-enabled backend showed:
- The welcome screen, with a single "Continue with Google" button and no inputs.
- `sessionPersistence: "encrypted"`, so DPAPI is available.
- The bridge exposes only the 7 auth functions plus the health check.
- A malformed onboarding payload was rejected by the main process.

Mutation checks confirm the tests can fail:
- PKCE always accepting → `wrongVerifierFailsAndBurnsTheCode` failed.
- No revocation on replay → `replayingAConsumedRefreshTokenRevokesTheWholeSession` failed.
- Refresh not single-flight → the concurrency test failed (5 refreshes instead of 1).

### Requires manual verification (not executed)

- **Live Google sign-in end to end:** no Google OAuth client credentials were available. This
  covers consent, the callback, the loopback handoff in a real browser, and the session
  remembered across a real restart. Follow the manual QA checklist in
  [authentication.md](authentication.md#manual-qa-checklist-requires-real-google-credentials).
- **"Continue with Google" in the real app:** not clicked, because it would have opened your
  browser with a placeholder client.
- **`127.0.0.1` redirect URI:** whether Google Cloud Console accepts it for a Web client has not
  been checked; a `localhost` fallback is documented.

### Known limitations

- **Session lifetime:** an absolute 30-day session (no sliding renewal), and no device list or
  "sign out everywhere".
- **Single instance:** rate limiting is in memory and single-instance, with no proxy support
  (`X-Forwarded-*` ignored).
- **Java version:** still compiled for Java 21 but only executed on JDK 25.
- **Mockito warning:** backend tests still print the harmless Mockito self-attach warning on
  JDK 25.
- **Electron binary after `npm ci`:** `npm ci` removes the downloaded Electron binary, and it's
  fetched again on the next run.
- **Leftovers from the earlier codebase:** they were removed on 2026-11-22 after a verified
  backup. These were the old `hyperdrive-redis-1` container, its volume, and the PostgreSQL 17
  volume `hyperdrive_pgdata`. The backups are in `C:\Users\chaud\Downloads\hyperdrive-old-docker-backup\`,
  outside the repo. Only the new `hyperdrive-postgres-1` and `hyperdrive_postgres-data` remain.

### Next suggested batch

Google Drive connection as a **separate** consent flow:
- Drive-specific scopes and an encrypted provider-token store.
- A connected-accounts model, where disconnecting never deletes the HyperDrive account.
- Read-only listing in the Files view.

## Batch 1: monorepo foundation (2026-11-21)

### Completed

- Monorepo layout: `backend/`, `desktop/`, `agent/` and `vfs/` (README only, planned), `docs/`,
  `compose.yaml`, `.env.example`, `.gitignore`.
- **Desktop shell:** Electron 45.4.1 + electron-vite 6.0.0 + Vite 8.3.8 + React 19.3.1 +
  TypeScript 6.0.3.
  - Sidebar navigation with distinct empty states for Overview, Files, Cloud Accounts,
    Performance and Settings.
  - "Development build" badge.
  - Backend status indicator: checking, connected or unavailable, with reason-specific text.
  - Disabled Google Drive and Dropbox connect buttons, each explained through
    `aria-describedby`.
  - Hardened Electron configuration: sandbox, context isolation, a one-function bridge, IPC
    sender and argument validation, navigation and window-open blocking, permission denial,
    and separate dev and production CSPs.
- **Backend:** Spring Boot 4.2.0, Java release 21, Maven Wrapper 3.3.4 (Maven 3.9.16).
  - `GET /api/v1/health` returns `{"status":"UP","service":"hyperdrive-backend"}` with
    `Cache-Control: no-store`.
  - Binds to `127.0.0.1:18080` by default. Error responses don't include internals.
- **Compose:** PostgreSQL 18 (volume and health check), plus Redis 8 behind the `redis` profile
  (password required, health check). Credentials come from the environment, and host ports bind
  to loopback only.

### Checks executed (Windows 11, Node 24.19.0, npm 11.17.0, JDK 25.0.5, Maven 3.9.16)

| Check | Command | Result |
| --- | --- | --- |
| Clean install from lockfile | `npm ci` | **Passed** |
| Desktop type check | `npm run typecheck` | **Passed** (0 errors) |
| Desktop lint | `npm run lint` | **Passed** (0 problems) |
| Desktop tests | `npm test` | **Passed**, 39 tests in 4 files |
| Desktop build | `npm run build` | **Passed** |
| Backend tests + package | `.\mvnw.cmd verify` | **Passed**, 7 tests, BUILD SUCCESS |
| Backend run (documented command) | `.\mvnw.cmd spring-boot:run` + `Invoke-RestMethod` | **Passed**, returned the expected JSON |
| Compose file syntax | `docker compose --env-file .env.example config -q` | **Passed**. Without `.env` it correctly fails on missing `POSTGRES_PASSWORD`. |
| Compose containers start / become healthy | `docker compose up -d` | **Not executed.** The Docker daemon was not running. |

Desktop test coverage:
- Empty states, branding and the development badge.
- Checking, connected and unavailable states, including a rejected bridge call, a missing
  bridge, and recheck-to-recovery.
- Sidebar navigation by mouse and keyboard, including `aria-current`.
- The disabled connect buttons and their accessible descriptions.
- Health-check behavior: success, unreachable, timeout, non-2xx, wrong service, `DOWN`, and a
  non-JSON body.
- Backend URL validation.
- Trusted-renderer URL checks.

Backend test coverage:
- Exact health JSON and the `no-store` header.
- 405 for POST, and 404 for other paths and `/actuator/*`.
- No stack traces or exception details in error responses.
- A full-context start on a real port with no PostgreSQL or Redis available.

**End-to-end manual probe (built app, real Electron window, read over the Chrome DevTools Protocol):**
- **Backend running:** showed "Backend: connected".
- **Backend JVM stopped, then "Check again":** showed "Backend: unavailable" ("could not be
  reached").
- **Backend restarted, then "Check again":** showed "connected".
- **Pointed at an unrelated Apache server on :8080:** showed "unavailable" with the "did not
  respond like the HyperDrive backend" message.
- **Renderer isolation:** `require` and `process` were undefined, and `window.hyperdrive`
  exposed only `checkBackendHealth`.
- **Blocked by policy:** a direct renderer `fetch` was blocked by the CSP, and `window.open`
  returned `null`.
- **`npm run dev`:** the window loaded from the Vite dev server with the dev CSP, and the bridge
  was present.

### Known limitations

- **Java 21:** the JDK on the development machine is 25. The code is compiled with
  `--release 21`, but it has **not been run on a JDK 21 runtime**.
- **Electron window checks:** a real window was opened and inspected programmatically on
  Windows 11. There are no automated Electron end-to-end tests (for example, Playwright) in the
  repository yet.
- **Not yet set up:** packaging, an installer, code signing, a `LICENSE` file and CI.
- **No authentication:** the backend has none and must stay bound to loopback.
- **Mockito warning:** the backend tests print Mockito's "self-attaching" warning on JDK 25.
  It's harmless today; configure Mockito as a Java agent before newer JDKs drop
  self-attachment.

### Next suggested batch

**Authentication and first-time username onboarding:**
- Google sign-in that creates a HyperDrive account on first sign-in.
- A username chosen manually during first-time onboarding, with validation and uniqueness
  checks.
- The backend gains PostgreSQL persistence and a real security configuration.
- The desktop gets a secure sign-in flow (system browser + loopback/PKCE, not an embedded
  login page).

Cloud-storage connections remain a separate, later batch.
