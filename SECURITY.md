# Security policy

HyperDrive is an open-source (GPL-3.0-only) Windows app that shows Google Drive and Dropbox as one
**read-only** drive. It runs on the user's PC and has no server: it talks to Google and Dropbox directly and
keeps provider sign-ins encrypted with Windows DPAPI
([ADR 0009](docs/adr/0009-release-model-c-local-only.md), [ADR 0010](docs/adr/0010-local-sign-in-and-token-storage.md)).
This page says how to report a vulnerability and what the project does and does not protect against. Design
notes: [docs/security.md](docs/security.md). The [threat model](docs/threat-model.md) dates from the older
self-hosted design; its parts about the app, agent, drive and cache still apply.

## Supported versions

HyperDrive is in beta. Only the newest release and the `main` branch receive security fixes. The installer is
**unsigned**; check it against `SHA256SUMS.txt` on the release page.

| Version | Supported |
| --- | --- |
| `main` and the newest release | Yes |
| Anything else | No |

## Reporting a vulnerability

Please report privately; **do not open a public issue** for a security problem.

- Email: **`<SECURITY_CONTACT_EMAIL — to be supplied by the maintainer>`**
- Or GitHub's private vulnerability reporting on this repository (Security → Report a
  vulnerability), when enabled.

Include what you found, the affected component (desktop, local agent, virtual drive, installer), how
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
(`hyperdrive-vfs.exe`), the installer, and the documented configuration. The `backend/` folder is unsupported
and not part of the app.
Examples: authentication or authorization bypass, token or key disclosure, cross-user or
cross-account data exposure, cache isolation or integrity failures, serving bytes of a different
file version, path or name handling that escapes the drive, remote code execution, and
injection into provider requests.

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
- **A compromised Google or Dropbox account**, or the provider itself.
- **Memory confidentiality:** Java and Electron can't guarantee that secrets or file bytes are wiped
  from memory; Windows may write memory to the page file.
- **Offline data loss or availability:** the drive needs the network; there is no offline copy.
- **Unsigned binaries:** builds are not code-signed; verify what you run.
