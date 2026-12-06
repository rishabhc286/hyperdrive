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
| Batch 13: release model C, design and docs (no product code) | Done, approved and merged 2026-12-01 (PRs #11, #13): ADRs 0009–0012, [batch-13-findings.md](batch-13-findings.md), [website-and-approvals.md](website-and-approvals.md), [write-support.md](write-support.md) |
| **Batch 14: app sign-in integration (model C)** | Done in code, merged 2026-12-01 (PR #14); **live: connecting Google Drive and Dropbox, mounting H: and opening files passed on 2026-12-01** (owner-reported, after two fixes: Google Desktop client secret, direct-mount open; see [sign-in.md](sign-in.md#live-results)); checklist steps 12–16 (Disconnect, Dropbox revoke, Google manual revoke, 7-day expiry) not run live yet: Google Drive and Dropbox connected from the app (PKCE S256, per-attempt state, loopback), DPAPI refresh tokens, refresh/reconnect, Disconnect, Dropbox revoke; the agent lists folders straight from the providers (folded in from the old "provider access" batch, owner choice 1a); HyperDrive sign-in and backend use removed from the app. Live sign-in: manual checklist in [sign-in.md](sign-in.md) |

## Next batches (all **PROPOSED** until approved; numbering from the owner's Batch 14 prompt, 2026-12-01)

| Batch | Scope | Depends on |
| --- | --- | --- |
| **15. Cache controls** | **In review** (branch `batch-15-cache`): cache folder (default `%LOCALAPPDATA%`, migration from Roaming, change = clear not move), low-disk reserve, owner's size values (5 GiB / 256 MiB / 1 TiB + Off, clamped with a message), "Remove all accounts from this PC", cleanup of old files ([ADR 0011](adr/0011-local-cache-model-c.md)). Manual checklist: [cache-checklist.md](cache-checklist.md) | 14 |
| **UI-1. App UI and UX** (moved before Batch 16 by the owner, 2026-12-03) | **In progress** (branch `batch-ui-1`): plain-language screens Home / Accounts / Files / Settings (developer tools under Settings → Advanced), first-run steps, drive status on every screen, "Turn on / Turn off" for the drive, two-list confirmations, "Show details" for errors, light and dark themes following Windows plus a System / Light / Dark choice with an ink-style switch (owner decision A), keyboard and screen-reader support, 125–150 % scaling. No behaviour, IPC or security changes. Guide and checklist: [ui.md](ui.md) | 15 |
| **UI-2. Windows integration** (owner approved 2026-12-03) | **In progress** (same branch `batch-ui-1`): window size/position memory, title bar and window background follow the theme (no dark flash), optional "turn on the drive when HyperDrive starts" (off by default). The see-through Mica background was tried and left out. Details: [ui.md](ui.md#batch-ui-2-windows-integration-owner-approved-2026-12-03) | UI-1 |
| **16. Reliability testing** | Real-WinFsp checks of the direct (model C) mount, network loss, agent restart, token expiry/refresh under load, long runs | 14 |
| **17. Windows installer** | Packaging, bundled Java runtime, bundled WinFsp MSI (licence to check), Electron fuses (SEC-L4), lifecycle (upgrade keeps data, uninstall asks about local data incl. cache, key and tokens), tray, auto-start off by default, logs, unsigned release notes, silent install/uninstall test on CI | 15, 16 |
| **18. Update check** | `version.json` from GitHub Releases, warn-only below the minimum version ([ADR 0012](adr/0012-update-check.md)); Settings → About | 17 |
| **19. Website and legal pages** | Static site content: home, download, privacy, terms, support/FAQ, optional donate, Google test-user request ([website-and-approvals.md](website-and-approvals.md)). Hosting and domain only after the owner decides and buys | Owner: domain decision |
| First public release (v0.1.0) | Dropbox public (development status, apply for production before/at 50 users); Google Drive invite-only in Testing; manual release by the owner | 17–19 |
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
