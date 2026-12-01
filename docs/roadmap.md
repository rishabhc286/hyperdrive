# Roadmap and owner decisions

Release-readiness order (owner, 2026-11-20): (1) working, tested vertical slice → (2) security
hardening → (3) CI/CD → (4) Windows installer. The first public release is read-only.

**Release model (owner, 2026-12-01): model C.** There is no hosted server; everything runs on the
user's PC. It is free, with at most an optional donate link. See
[ADR 0009](adr/0009-release-model-c-local-only.md). Model C needs app-side sign-in and provider
access **before** the installer, so the order below changed.

| Step | State |
| --- | --- |
| 1. Vertical slice (sign-in, Drive + Dropbox, mount, browse, ranged reads, cache), self-hosted architecture | Done, verified live (Batches 1–10.7) |
| 2. Security hardening | Done: **Batch 11** ([threat-model.md](threat-model.md), [../SECURITY.md](../SECURITY.md)) |
| 3. CI/CD | Done: **Batch 12**, merged 2026-11-29 (PR #1, `34c47b3`…`21d5142`). See [ci.md](ci.md) |
| Batch 13: release model C, design and docs (no product code) | **In review**: ADRs 0009–0012, [batch-13-findings.md](batch-13-findings.md), [website-and-approvals.md](website-and-approvals.md), [write-support.md](write-support.md). Done when the owner approves the ADRs and this roadmap. |

## Proposed batches (all **PROPOSED**, none approved; estimates are guesses, not measurements)

| Batch | Scope | Depends on |
| --- | --- | --- |
| **14. Provider access in the agent** | Port Google Drive and Dropbox listing/metadata from the backend (`GoogleDriveBrowser`, `DropboxBrowser`) into the agent; the agent serves the VFS from the provider directly (no `hdm_` metadata grants); tests with fake provider endpoints; backend untouched | ADR 0009 approved |
| **15. App integration: loopback sign-in and local tokens** | Connect Google Drive / Dropbox from the desktop with PKCE S256 + per-attempt `state` + **loopback** redirect (custom `hyperdrive://` links dropped: Google no longer supports them, see ADR 0010); DPAPI token store; refresh in the main process feeding the existing credential pump; Disconnect / Dropbox revoke / Remove all accounts; local profile id; remove HyperDrive sign-in, onboarding and backend health from the released app; live round with a Google test user and a Dropbox development app | 14, ADR 0010 approved |
| **16. Cache and update settings** | Cache folder (default `%LOCALAPPDATA%`, migration from Roaming), low-disk reserve, owner's size values; update check with `version.json` from GitHub Releases ([ADR 0012](adr/0012-update-check.md)); Settings → About | 15, ADRs 0011–0012 approved |
| **17. Windows installer** | The earlier installer plan without the backend URL setting: packaging, bundled Java runtime, bundled WinFsp MSI, Electron fuses (SEC-L4), lifecycle (upgrade keeps data, uninstall asks about local data incl. cache + key + tokens), tray, auto-start off by default, logs, unsigned release notes, `version.json` in `release.yml`, silent install/uninstall test on CI | 16 |
| **18. Website and legal pages** | Static site content: home, download, privacy, terms, support/FAQ, optional donate, Google test-user request ([website-and-approvals.md](website-and-approvals.md)). Hosting and domain only after the owner decides and buys | Owner: domain decision |
| **19. First public release (v0.1.0)** | Dropbox public (development status, apply for production before/at 50 users); Google Drive invite-only in Testing; manual release by the owner | 17, 18 |
| Later | Dropbox production approval (owner), Google verification + possible security assessment (owner), code-signing certificate, write support ([write-support.md](write-support.md)), auto-update | Owner decisions |

**Removed:** there is no hosted-gateway / hosted-backend batch, and the installer's "backend URL"
setting is gone.

The backend stays in the repo and in CI, but isn't shipped and is **unsupported** (owner,
2026-12-01). Whether to remove it is decided later.

Optional performance ideas (PERF-1 Google WAV seek variance, "keep on this device") remain
unscheduled.

Deferred (not planned for the first release): offline availability, Google Docs export,
writes/sync, advanced sync icons.

## Owner decisions

1. **Google buffer sharing and video tail prefetch:** approved with conditions (2026-11-29).
   Implemented in Batch 10.7 (`364249b`,
   [ADR 0008](adr/0008-shared-google-buffers-and-tail-prefetch.md)). Conditions: memory only,
   hard caps, short expiry, dropped with the file's last handle, keyed per
   user/account/mount generation, size and modified time re-checked on every open, cleared on
   logout/disconnect/unmount/agent restart/credential loss. Tail prefetch applies to recognized
   video types only, once per open, with a fixed cap, cancelled on close, counted, rate limited
   and behind a setting.
2. **Google revocation stays manual-only** (2026-11-29). With the self-hosted design, sign-in and
   Drive shared one Cloud project. Under model C there's no Google sign-in; ADR 0010 proposes
   keeping it manual until Google's "all clients under that project" wording is clarified. See
   [google-drive.md](google-drive.md).
3. **Dropbox "Revoke access and disconnect"** is a separate, explicit action. Ordinary Disconnect
   is local unlinking only. This is unchanged under model C.
4. **CI failure policy** (2026-11-29, Batch 12): fail on High and Critical vulnerabilities (lower
   ones warn), on any license that isn't clearly GPL-3.0-compatible, and on any secret finding.
5. **`main` is protected** (2026-11-29) by the repository ruleset `protect-main`:
   - pull request required (0 approvals);
   - the 10 CI/Security/CodeQL checks required (from GitHub Actions);
   - linear history, no force-push, no deletion, no bypass actors;
   - "up to date before merging" off.

   Merge with "Rebase and merge" or "Squash and merge". Settings: [ci.md](ci.md).
6. **Release model C** (2026-12-01): no hosted server; data, cache and tokens on the device
   (DPAPI); free with an optional donate link; unsigned first release; manual updates through a
   version file and a download page; installer on GitHub Releases; static website; Google Drive
   stays in Testing; Dropbox is the main public provider; write support later (upload first).
   See [ADR 0009](adr/0009-release-model-c-local-only.md).

7. **Batch 13 questions** (owner, 2026-12-01):
   - **Cache size:** default 5 GiB, minimum 256 MiB, maximum 1 TiB, plus Off (= today's values).
   - **Encrypt the cache at rest:** yes, as today.
   - **Self-hosting:** the backend stays in the repo, **unsupported**; whether to remove it is
     decided later.
   - **Domain:** bought **later**, before the website goes public (no purchase now).
   - **Below the minimum supported version:** **warn**, don't block.
   - **Google revoke:** stays **manual-only** for now.
