# ADR 0014: Windows installer (Batch 18)

- Status: Accepted by the owner 2026-12-06 ("go as recommended" on Q1–Q7); built in Batch 18
- Related: ADR 0009 (release model C), ADR 0011 (cache), ADR 0013 (local log), security.md SEC-L4

## Context

Model C needs a download that a non-technical person can install and use: no Java, Docker, database,
backend or manual WinFsp install. Until Batch 18 an installed (packaged) Electron app couldn't find
the agent jar, a Java runtime or the drive program, and WinFsp had to be installed by hand.

## Decisions

1. **electron-builder (NSIS), per-user install** (Q2-A): `%LOCALAPPDATA%\Programs\HyperDrive`, no admin
   rights for HyperDrive itself, upgrades without a prompt. electron-builder 26.18.0 is a new dev
   dependency (MIT; owner approved Q5). Its tree pulled `tar` 7.5.x with a High advisory
   (GHSA-25mm-r35j-6hgm and others, fixed in 8.x): pinned with an npm `overrides` entry `tar: 8.1.3`;
   `npm audit` then shows 0 high, 11 moderate (build-time only, `minimatch`/`glob` under
   electron-builder; the Security CI fails on High/Critical only).
2. **Private Java runtime** made with `jlink` from Temurin 21 (Q5): modules from `jdeps` on the agent jar
   plus `jdk.crypto.ec` (TLS key exchange; not visible to jdeps). The installed app uses only this
   runtime. Verified: TLS 1.3 to Google and Dropbox endpoints, the real agent with real accounts.
3. **WinFsp 2.1.25156 bundled** (Q1-A, the version every check used), embedded in `Setup.exe`, SHA-256
   pinned in `prepare.mjs` and CI. Installed with `msiexec /i … /qn /norestart` through one elevated
   `ShellExecuteEx("runas")` **before** any HyperDrive file is written, only when WinFsp is missing or
   older (registry "installed programs" entries named `WinFsp *`, highest `DisplayVersion`). Never
   downgraded. Refused or failed → plain message, installer exits, nothing installed.
4. **Licence:** WinFsp's FLOSS exception (`License.txt`, identical to the v2.1 tag) allows shipping the
   unmodified MSI with GPL software that isn't distributed with proprietary software, **if** the notice
   "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos" and a link to the WinFsp
   repository appear in the UI and user documentation. Done: Help → About HyperDrive, the installer's
   WinFsp message, README, installer.md, THIRD-PARTY-NOTICES.md. All bundled notices ship in
   `resources\licenses`.
5. **Uninstall** (Q3-A): asks cache (default yes), accounts/settings/logs (default no), WinFsp (default
   no). Cleanup runs through the app's own code (`--hyperdrive-uninstall-cleanup`), so the exact-format
   checks of Batch 15 exist once. Old-format files are always removed.
6. **Upgrade** closes the app gracefully first (window close → drive off, agent stop), then
   electron-builder's own check force-closes leftovers. Data and cache are outside the install folder.
7. **Electron fuses on** (SEC-L4), except `grantFileProtocolExtraPrivileges` (needed by the `file://`
   ES-module renderer; tested).
8. **Signing-ready, disabled** (first release unsigned); publisher name "Rishabh Chaudhary" (Q4-A,
   confirmed by the owner; can change with a brand name later).
9. **CI** (Q6-A, Q7-A): reusable `installer.yml` (build + clean-runner smoke test) on every PR and on
   release tags; not a required check unless the owner adds it (owner, 2026-12-06: decide after measuring
   CI time; more than 10–15 minutes per PR → release tags only).
10. **Sign-in configuration** (owner, 2026-12-06; details in ADR 0010 §5): client ids from repository
    variables; the Google client secret only in release builds, from the repository secret
    `HYPERDRIVE_GOOGLE_CLIENT_SECRET`; every other build is refused by a build check if it contains one.

## Consequences

- Installer 149.8 MiB; installed program files 408.7 MiB (both measured on the 2026-12-06 local build).
- The uninstaller runs `HyperDrive.exe` once in cleanup mode; a broken app binary means only the
  old-format/cache cleanup is skipped (the folder is still removed).
- A PC that blocks driver installs gets no HyperDrive at all (by design: no half-working install).
  Not tested against a real block yet (Batch 20).
- PowerShell is used by the installer only to find running HyperDrive processes (as electron-builder
  itself does); elevation uses no shell.
