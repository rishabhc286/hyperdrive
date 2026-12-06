# Security policy

HyperDrive is an open-source (GPL-3.0-only), self-hosted desktop app that shows Google Drive and
Dropbox as one **read-only** Windows drive. Each operator runs their own backend, database and OAuth
apps. This page says how to report a vulnerability and what the project does and does not protect
against. The detailed model is in [docs/threat-model.md](docs/threat-model.md); the design notes are
in [docs/security.md](docs/security.md).

> **Release model C (decided 2026-12-01; app part built in Batch 14, live verification pending):**
> the app has no backend. Provider tokens will be stored on the user's PC with Windows DPAPI, and the app
> will talk to Google Drive and Dropbox directly. The design is in
> [ADR 0009](docs/adr/0009-release-model-c-local-only.md) and
> [ADR 0010](docs/adr/0010-local-sign-in-and-token-storage.md). The threat model will be updated
> when that is implemented. Until then, this page describes the self-hosted development
> architecture.

## Supported versions

HyperDrive has **no released version yet**. Only the current `main` branch receives security fixes.
Development builds, including the Windows installer built since Batch 18, are **unsigned**; don't
run them for people who haven't chosen to run development software.

| Version | Supported |
| --- | --- |
| `main` (unreleased) | Yes |
| Anything else | No |

## Reporting a vulnerability

Please report privately; **do not open a public issue** for a security problem.

- Email: **`<SECURITY_CONTACT_EMAIL — to be supplied by the maintainer>`**
- Or GitHub's private vulnerability reporting on this repository (Security → Report a
  vulnerability), when enabled.

Include what you found, the affected component (desktop, local agent, virtual drive, backend), how
to reproduce it, and the impact you expect. Please don't include real tokens, personal files or
other people's data; synthetic examples are enough.

## What to expect

These are goals for a volunteer-maintained project, not guarantees:

- Acknowledgement within **5 working days**.
- An initial assessment (accepted / need more information / not a vulnerability) within
  **14 days**.
- A fix or mitigation on `main` as soon as practical, prioritized by severity; we'll agree a
  disclosure date with you (default: when the fix is available, at most 90 days after the report).
- Credit in the fix notes if you want it.

## Scope

In scope: the desktop app (Electron main, preload, renderer), the local agent, the virtual drive
(`hyperdrive-vfs.exe`), the backend and its database schema, and the documented configuration.
Examples: authentication or authorization bypass, token or key disclosure, cross-user or
cross-account data exposure, cache isolation or integrity failures, serving bytes of a different
file version, path or name handling that escapes the drive, remote code execution, and
injection into provider or backend requests.

Out of scope: vulnerabilities in Google Drive, Dropbox, WinFsp, Electron, the JDK or other
upstream projects (report those upstream; tell us if HyperDrive is affected), social engineering,
denial of service by the machine's own user, and findings that need administrator rights or an
already-compromised Windows account (see below).

## What HyperDrive does not protect against

- **Malware or another program running as the same Windows user.** It can read the user's files,
  the DPAPI-protected keys, process memory (decrypted file bytes in the agent's memory buffers,
  tokens in the desktop process) and the encrypted cache together with its key. Windows user
  separation is the boundary.
- **An administrator or SYSTEM-level attacker** on the PC, or a stolen, **unlocked** laptop session.
- **A compromised or malicious backend operator.** The backend stores the users' provider refresh
  tokens (encrypted with the operator's key) and can therefore read their cloud files. Use only a
  backend you run or trust.
- **A compromised Google or Dropbox account**, or the provider itself.
- **Memory confidentiality:** Java and Electron can't guarantee that secrets or file bytes are wiped
  from memory; Windows may write memory to the page file.
- **Offline data loss or availability:** the drive needs the network; there is no offline copy.
- **Unsigned binaries:** development builds are not code-signed; verify what you run.
