# Continuous integration and releases (Batch 12)

All workflows live in `.github/workflows/`. Every workflow runs with `contents: read` unless a job
needs more (listed below); third-party actions are pinned to full commit SHAs (version in a comment;
Dependabot proposes updates); every job has a timeout; concurrent runs of the same ref are cancelled
(except releases). Checkouts don't keep the token (`persist-credentials: false`). Caches hold only
Maven and npm downloads, keyed by `pom.xml` / `package-lock.json` (nothing that can contain tokens or
user data). No secret is used by CI; the release workflow reads only `github.token` and the optional
signing secret's *presence*.

## Workflows

| Workflow | Trigger | What it runs | Runner |
| --- | --- | --- | --- |
| `ci.yml` — CI | pull requests, pushes to `main`, manual | backend `mvnw verify` with a PostgreSQL 18 **service container** (`HYPERDRIVE_TEST_DB_URL`), then fails if any test was skipped (the integration tests skip themselves without Docker); agent `mvnw verify`; desktop `npm ci`, lint, typecheck, vitest, build; VFS: installs the WinFsp 2.1 SDK (MSI pinned by SHA-256), `vfs\build.cmd` (MSVC build with the Batch 11 hardening flags + native unit tests) | Ubuntu 24.04 (backend), Windows Server 2022 (agent, desktop, VFS) |
| `security.yml` — Security | PRs, pushes to `main`, weekly, manual | `npm audit --audit-level=high`; `tools/osv-check.mjs --fail-on=HIGH` on the runtime Maven dependencies; `tools/license-check.mjs --strict`; `tools/secret-scan.mjs` over the tree and full history | Ubuntu |
| `codeql.yml` — CodeQL | PRs, pushes to `main`, weekly, manual | CodeQL `security-extended` for `java-kotlin`, `javascript-typescript` and `actions` (results under Security → Code scanning; needs `security-events: write`) | Ubuntu |
| `release.yml` — Release | tags `v*` | version gate (tag = backend/agent/desktop versions, no `-SNAPSHOT`); signing gate (placeholder); full builds + tests; artifacts `hyperdrive-backend-*.jar`, `hyperdrive-agent.jar`, `hyperdrive-desktop-build.zip`, `hyperdrive-vfs.exe`; CycloneDX SBOMs (Maven plugin 2.9.3, `@cyclonedx/cyclonedx-npm` 7.0.1); `version.json` (update check, ADR 0012); `SHA256SUMS.txt`; build-provenance attestation (`actions/attest-build-provenance`, Sigstore; free for public repositories); **draft** release via `gh release create --draft`. Final job needs `contents: write`, `id-token: write`, `attestations: write` | Ubuntu + Windows |
| `installer.yml` — Installer (Batch 18) | called by `ci.yml` (job "Installer", every PR and push to `main`) and `release.yml`; manual | job 1: agent jar, `vfs\build.cmd`, desktop build, `desktop/scripts/installer/prepare.mjs` (jlink Temurin 21 runtime, WinFsp MSI pinned by SHA-256, licences), `electron-builder` → `HyperDrive-Setup-<v>.exe` + `.sha256` (artifact `installer`, 14 days). Job 2, on a second clean runner: `smoke.ps1 -ExpectWinFspInstall` (silent install incl. quiet WinFsp install, launch with no external Java, upgrade over the running app, silent uninstall). **Not a required check** unless the owner adds "Build Setup.exe" / "Install, launch, upgrade, uninstall" to `protect-main`. See [installer.md](installer.md) | Windows Server 2022 |
| `dependabot.yml` | weekly | update PRs for Maven (`/backend`, `/agent`), npm (`/desktop`), GitHub Actions | — |

### Failure policy (confirmed by the owner on 2026-11-29, Batch 12)

- Vulnerabilities: **fail on High and Critical**; Moderate/Low are printed as warnings (OSV severity
  from the GitHub-reviewed level; an unrated advisory counts as High so it isn't missed).
- Licenses: fail on anything not clearly GPL-3.0-compatible (declared license, `--strict`).
- Secrets: fail on any finding (synthetic test values are reported separately, not failed).
- CodeQL: alerts appear in code scanning; whether they block merging is a branch-protection choice.

### Release and signing

- Publishing stays manual: open the draft release on GitHub, check the artifacts and checksums,
  then publish.
- Since Batch 18 the draft release also carries `HyperDrive-Setup-<v>.exe` and its `.sha256`.
- No signing yet: signing-ready but disabled ([installer.md](installer.md#signing-ready-disabled)). The signing gate fails a release when the repository variable
  `SIGNING_REQUIRED` is `true` and the secret `WINDOWS_SIGNING_CERT` is missing, and also while no
  signing step exists, so a release can't silently ship unsigned once signing is required.
- Verify provenance: `gh attestation verify <file> --repo rishabhc286/hyperdrive`.

## Recommended branch protection for `main` (not applied; the owner decides)

Apply only after the checks below have run at least once (GitHub lists a check only once it has
reported). GitHub → **Settings → Branches → Add branch protection rule**, pattern `main`:

| Setting | Value |
| --- | --- |
| Require a pull request before merging | on; required approvals **0** while there is one maintainer (1 with more); dismiss stale approvals on new commits: on |
| Require status checks to pass before merging | on; require branches to be up to date: on |
| Required checks | `Backend (Java 21, PostgreSQL service)`, `Local agent (Java 21, Windows)`, `Desktop (lint, typecheck, unit tests, build)`, `Virtual drive (C++20, MSVC, WinFsp SDK; unit tests only)`, `npm audit (desktop)`, `Maven dependencies (OSV.dev) and licenses`, `Secret scan (tree and full history)`, `CodeQL (java-kotlin)`, `CodeQL (javascript-typescript)`, `CodeQL (actions)` |
| Require linear history | on |
| Allow force pushes | **off** |
| Allow deletions | **off** |
| Do not allow bypassing the above settings | optional (on also blocks the owner) |

Also under **Settings → Code security**: Dependabot alerts and security updates, secret scanning
with push protection, and code scanning (CodeQL results) on.

## What CI does NOT cover (manual)

| Not in CI | Why | How to run it |
| --- | --- | --- |
| Real WinFsp mount checks (`fixture-mount-check`, `agent-mount-check`, `content-mount-check`, `reliability-check`, `app-compat-check`, `stream-fixture-bench`, `paced-fixture-check`, `vlc-seek-check`) | need the WinFsp **driver** loaded, a free drive letter, VLC/Edge | `docs/verification.md`, commands in CONTRIBUTING.md |
| `key-protection-check` | needs real DPAPI with a desktop user profile and Electron | `node vfs\tests\key-protection-check.mjs agent desktop` |
| Live Google Drive / Dropbox checks (`live-drive-check`, `live-lifecycle-observer`, `video-bench`, `live-first-frame`, `large-file-check`) | need real accounts, OAuth apps and a signed-in app | `docs/live-verification.md` |
| The Electron GUI (beyond the installer smoke test's launch) | not driven in CI | `npm run dev` |
| Installer dialogs (WinFsp message, uninstall questions), refused UAC, a PC that blocks drivers | need a person (CI runs silent installs only) | [installer-checklist.md](installer-checklist.md) |
| C++ static analysis (CodeQL `c-cpp`) | needs the WinFsp SDK build on Windows | possible follow-up |

The desktop unit tests include an agent smoke test that is **skipped** when
`agent/target/hyperdrive-agent.jar` is absent, as on the desktop CI job.

## Run the same steps locally

See [CONTRIBUTING.md](../CONTRIBUTING.md). Workflow syntax: `actionlint` (Batch 12 used v1.7.12)
with ShellCheck (v0.11.0) for the `bash` steps: `actionlint -shellcheck <path to shellcheck>`. The
`pwsh`/`cmd` steps are not linted by either tool. `dependabot.yml` and the issue forms were checked
against the SchemaStore schemas (`dependabot-2.0`, `github-issue-forms`, `github-issue-config`) with
`yaml` + `ajv`; a broken copy was rejected (control). GitHub's own parser is the final word.
