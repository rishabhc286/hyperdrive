# Roadmap and owner decisions

Release-readiness order (owner, 2026-11-20): (1) working, tested vertical slice → (2) security
hardening → (3) CI/CD → (4) Windows installer. The first public release is read-only.

| Step | State |
| --- | --- |
| 1. Vertical slice (sign-in, Drive + Dropbox, mount, browse, ranged reads, cache) | Done, verified live (Batches 1–10.7) |
| 2. Security hardening | Done: **Batch 11** (this document's companion: [threat-model.md](threat-model.md), [../SECURITY.md](../SECURITY.md)) |
| 3. CI/CD: backend, agent, desktop, native VFS on Windows runners; versioned artifacts and checksums; executed vs. needs-Windows/WinFsp/real-credential tests clearly separated | Done: **Batch 12**, merged 2026-11-29 (PR #1, `34c47b3`…`21d5142`). CI, Security and CodeQL green on GitHub-hosted runners (PR and `main`); release workflow verified by a `v0.0.0` dry run (draft deleted). See [ci.md](ci.md) |
| 4. Windows installer: bundled JRE, WinFsp prerequisite guidance, install/upgrade/uninstall/logs/crash recovery, tray UI in the user's context, configurable auto-start, code-signing configuration (never claim signed releases without a real certificate), Electron fuses (SEC-L4) | **Remaining: Batch 13** |

Optional performance work: Batch 10.7 (Google buffer sharing, tail prefetch) is **already done**
(`364249b`, [ADR 0008](adr/0008-shared-google-buffers-and-tail-prefetch.md)); the Batch 12 prompt
listed it as remaining, which no longer matches the repository. Further optional performance ideas
(PERF-1 Google WAV seek variance, "keep on this device") are not scheduled.

Deferred (not planned for the first release): offline availability ("keep on this device"),
Google Docs export, writes/sync, advanced sync icons.

## Owner decisions

1. **Google buffer sharing and video tail prefetch** — approved with conditions (2026-11-29). The
   Batch 11 prompt asked to list them for a later optional Batch 10.7; they had already been
   implemented and verified under that approval earlier the same day (Batch 10.7, commit `364249b`,
   [ADR 0008](adr/0008-shared-google-buffers-and-tail-prefetch.md)). Conditions as recorded there:
   memory only, hard caps, short expiry, dropped with the file's last handle, keyed per
   user/account/mount generation, size and modified time re-checked on every open, cleared on
   logout/disconnect/unmount/agent restart/credential loss; tail prefetch for recognized video
   types only, once per open, fixed cap, cancelled on close, counted, rate limited, with a setting.
2. **Google revocation stays manual-only** (2026-11-29). Revocation removes every scope a Google
   account granted to the Cloud project, so while sign-in and Drive share a project it would also
   remove sign-in consent. Pre-release fix: a separate Drive-only Cloud project, then a guarded
   per-connection revoke. The app shows the manual steps (myaccount.google.com/permissions). See
   [google-drive.md](google-drive.md).
3. **Dropbox "Revoke access and disconnect"** is a separate, explicit action; ordinary Disconnect is
   local unlinking only (checkpoint, ADR-level rule in CLAUDE.md / security.md).
4. **CI failure policy** (2026-11-29, Batch 12): fail on High and Critical vulnerabilities (lower
   ones warn), on any license that isn't clearly GPL-3.0-compatible, and on any secret finding.
5. **`main` is protected** (2026-11-29) by the repository ruleset `protect-main`: pull request
   required (0 approvals), the 10 CI/Security/CodeQL checks required (from GitHub Actions), linear
   history, no force-push, no deletion, no bypass actors; "up to date before merging" off. Merge with
   "Rebase and merge" or "Squash and merge". Settings: [ci.md](ci.md).
