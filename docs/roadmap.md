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

## Next batches (all **PROPOSED** until approved; numbering from the owner's Batch 17 prompt, 2026-12-06)

Order (owner, 2026-12-06): 16 UI (= UI-1 + UI-2, done), **17 reliability**, 18 installer, 19 domain,
20 clean-machine testing and update check, 21 website, 22 closed beta, 23 approvals, 24 public launch.
Batches numbered 16–19 before 2026-12-06 were renumbered to match (reliability 16 → 17, installer
17 → 18, update check 18 → 20, website 19 → 21).

| Batch | Scope | Depends on |
| --- | --- | --- |
| **15. Cache controls** | **Done, merged 2026-12-03** (PR #16): cache folder (default `%LOCALAPPDATA%`, migration from Roaming, change = clear not move), low-disk reserve, owner's size values (5 GiB / 256 MiB / 1 TiB + Off, clamped with a message), "Remove all accounts from this PC", cleanup of old files ([ADR 0011](adr/0011-local-cache-model-c.md)). Manual checklist: [cache-checklist.md](cache-checklist.md) | 14 |
| **16 / UI-1. App UI and UX** (moved before reliability by the owner, 2026-12-03) | **Done, merged 2026-12-06** (PR #18, `982d4a2`): plain-language screens Home / Accounts / Files / Settings (developer tools under Settings → Advanced), first-run steps, drive status on every screen, "Turn on / Turn off" for the drive, two-list confirmations, "Show details" for errors, light and dark themes following Windows plus a System / Light / Dark choice with an ink-style switch (owner decision A), keyboard and screen-reader support, 125–150 % scaling. No behaviour, IPC or security changes. Guide and checklist: [ui.md](ui.md) | 15 |
| **16 / UI-2. Windows integration** (owner approved 2026-12-03) | **Done, merged 2026-12-06** (same PR #18): window size/position memory, title bar and window background follow the theme (no dark flash), optional "turn on the drive when HyperDrive starts" (off by default). The see-through Mica background was tried and left out. Details: [ui.md](ui.md#batch-ui-2-windows-integration-owner-approved-2026-12-03) | UI-1 |
| **17. Reliability testing and user diagnostics** | **Done, merged 2026-12-06** (PR #20, `300dd0d`); manual checks R1–R16 partly run (R15 passed live): failure cases (disconnect/remove all during a read, network loss, forced kill, > 4 GiB, cache limit/clear during a read, low disk, Google 7-day and Dropbox refresh refusal, blocked drivers) fixed and tested or covered by a manual check ([reliability-checklist.md](reliability-checklist.md)); a stuck agent can't outlive the app; one local rotating redacted log with "Copy log for support" ([ADR 0013](adr/0013-local-diagnostics-log.md)); [troubleshooting.md](troubleshooting.md) | 14, 15 |
| **18. Windows installer** | **Done, merged 2026-12-07** (PR #21, fixes PR #24); released as v0.1.0 (2026-12-08, which has a wrong build setting: replaced by v0.1.1): one per-user NSIS `Setup.exe` (electron-builder) with a jlink Temurin 21 runtime, the agent, the drive program and the WinFsp 2.1 MSI (installed quietly when missing or older, never downgraded, one UAC prompt; licence allows it with a visible notice); upgrade keeps data and cache; uninstall asks about cache / accounts+settings+logs / WinFsp; Electron fuses (SEC-L4); signing-ready, unsigned; CI build + clean-runner smoke test. [installer.md](installer.md), [ADR 0014](adr/0014-windows-installer.md), [installer-checklist.md](installer-checklist.md). Tray and Windows sign-in auto-start were not in the Batch 18 prompt | 15, 17 |
| **25. Faster video start and seek** (owner request 2026-12-09; inserted, numbered after 24 so 19–24 keep their numbers) | **Done, merged 2026-12-09** (PR #27; **passed live 2026-12-09**: first picture 1.0–3.9 s cold, 0.9–1.3 s on replay): reads start where the player reads (no waiting for the head of a 4 MiB chunk), Dropbox handles share buffers, connection warm-up without tokens, Google chunks cached after a later version check, read-ahead 48 MiB (owner-approved A + B). [ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md), [performance.md](performance.md#batch-25-faster-start-and-seek-adr-0015-2026-12-09) | 17 |
| **19. Domain** | Owner buys the domain (decided: later, before the website goes public) | Owner |
| **20. Clean-machine testing and update check** | **Update check built** 2026-12-10 (not merged); the clean-PC test is open ([launch-plan.md](launch-plan.md#1-clean-pc-test-batch-20)). Install and use on PCs other than the development PC; `version.json` from GitHub Releases, warn-only below the minimum version ([ADR 0012](adr/0012-update-check.md)); Settings → Updates | 18 |
| **21. Website and legal pages** | **Pages written** 2026-12-10 in `website/` (not merged, not online): needs the domain, a contact address and the owner's approval. Static site content: home, download, privacy, terms, support/FAQ, optional donate, Google test-user request ([website-and-approvals.md](website-and-approvals.md)) | 19 |
| **22. Closed beta** | Prepared: [launch-plan.md](launch-plan.md#3-closed-beta-batch-22). A small group of invited users | 20, 21 |
| **23. Approvals** | Prepared: [launch-plan.md](launch-plan.md#4-google-verification-batch-23). Dropbox production approval, Google verification (owner) | 21 |
| **24. Public launch** | Prepared: [launch-plan.md](launch-plan.md#6-public-launch-batch-24). Dropbox public; Google Drive invite-only while in Testing; manual release by the owner | 22, 23 |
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
