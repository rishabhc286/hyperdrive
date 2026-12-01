# ADR 0009: Release model C: everything on the user's PC, free to use

- **Status:** decision **accepted by the owner** (2026-12-01). The implementation plan in this ADR
  and in ADRs 0010–0012 is **proposed** and waits for the owner's approval.
- **Context docs:** [roadmap.md](../roadmap.md), [batch-13-findings.md](../batch-13-findings.md),
  [ADR 0010](0010-local-sign-in-and-token-storage.md) (sign-in),
  [ADR 0011](0011-local-cache-model-c.md) (cache), [ADR 0012](0012-update-check.md) (updates),
  [website-and-approvals.md](../website-and-approvals.md)

## Context

Until now HyperDrive was built as a self-hosted system. Each operator runs a Spring Boot backend
with PostgreSQL. The backend:

- signs users in with Google and creates a "HyperDrive account";
- holds every connected Google Drive and Dropbox account's tokens (AES-GCM encrypted);
- lists folders and file metadata for the app and the drive;
- hands short-lived provider access tokens to the local agent (ADR 0002) and gives the agent
  metadata-only grants (ADR 0004).

The owner's goal is a public release where a non-technical user downloads the app, opens it,
connects a cloud account and uses the drive. They don't install Docker, create OAuth apps or run
a server. Three models were compared on 2026-11-30:

- **A:** self-hosted only.
- **B:** a hosted backend run by the owner.
- **C:** no server; everything on the user's PC.

## Decision

1. **Model C.** HyperDrive ships as a desktop app only. The app talks to Google Drive and Dropbox
   directly from the user's PC. There is no HyperDrive server, no "HyperDrive account" and no
   HyperDrive sign-in; the user only connects storage accounts.
2. **Data stays on the device.** File bytes, file metadata, the cache and provider tokens never
   leave the user's PC except in requests to Google or Dropbox themselves. Tokens are protected
   with Windows DPAPI (Electron `safeStorage`, as the cache key is today).
3. **Free, no charges.** At most an optional donate link on the website. No feature is locked
   behind a donation, and the app never asks for one.
4. **Distribution.** Installers are published through **GitHub Releases**. A **static website**
   provides the download link, privacy policy, terms and support. The first release is
   **unsigned**. Updates are **manual**: the app checks a version file and links to the download
   page (ADR 0012).
5. **Providers.** **Dropbox** is the main public provider. **Google Drive stays in Testing status**
   (invite-only test users) until Google verification is done. See
   [website-and-approvals.md](../website-and-approvals.md).
6. **Backend and PostgreSQL stay in the repository but are not shipped or used at launch.**
   - The installer contains no backend.
   - The released app does not contact a backend.
   - `backend/`, `compose.yaml` and their tests stay buildable and keep running in CI until the
     owner decides otherwise. Self-hosting is **unsupported** (see
     [Owner decisions](#owner-decisions-2026-12-01)).
   - Code that moves to the desktop or agent (provider listing, token refresh) is ported, not
     shared, so the backend keeps working unchanged in the meantime.
7. **Read-only stays.** Write support is a future feature (upload first, then overwrite, rename
   and delete). See [write-support.md](../write-support.md); nothing here changes that.

## What changes in the existing design (summary, details in ADR 0010)

| Today (self-hosted) | Model C (proposed) |
| --- | --- |
| Google sign-in creates a HyperDrive account (backend) | No HyperDrive account. The app has a local profile (a random id per Windows user) |
| Provider tokens encrypted in PostgreSQL | Refresh tokens wrapped with DPAPI in `%APPDATA%\HyperDrive\accounts\` |
| Backend refreshes tokens and delegates access tokens to the agent (ADR 0002) | The desktop main process refreshes tokens with the provider and hands access tokens to the agent over the same authenticated loopback channel |
| Backend lists folders and file metadata; agent uses `hdm_` metadata grants (ADR 0004) | The agent lists folders and reads metadata from the provider directly |
| Cache keyed per HyperDrive user id | Cache keyed per local profile id (ADR 0011) |
| Backend URL setting planned for the installer | Removed: there is no server |

ADRs 0002 and 0004 stay accurate for the self-hosted code. They will be marked superseded
**for the released app** when the implementation batches land.

## Consequences

**Good**
- No running cost, and no central store of everyone's tokens to breach.
- The user's data never reaches the project owner. The privacy policy can say so plainly.
- It fits an open-source, GPL-3.0 project.

**Costs and risks**
- **Big change before the installer.** Proposed: three implementation batches before the
  installer (see [roadmap.md](../roadmap.md)). This is an estimate, not a measured figure.
- **Client IDs ship inside the app** (Google desktop client id and its non-confidential secret,
  Dropbox app key). Anyone can copy them, and API quota is shared by all users. Details and
  mitigations are in ADR 0010.
- **No remote kill switch for a user.** The owner can't revoke one user's access; only the user
  (or the provider) can. The owner can only disable the whole client.
- **Google Testing limits** stay until verification: only listed test users, refresh tokens that
  expire after 7 days, and a 100-user cap.
- **Support is harder.** There are no server logs; diagnostics are local only and shared only
  when the user chooses.
- **Self-hosted users**, if self-hosting is kept, run a different flow from the released app.

## Alternatives rejected

- **A (self-hosted only):** doesn't meet the goal; a normal user can't run a backend.
- **B (hosted backend):** the owner would hold every user's tokens and pay for hosting. Google's
  security assessment applies whenever restricted-scope data is stored on or sent through a
  server. Rejected by the owner on 2026-12-01.

## Owner decisions (2026-12-01)

- **Self-hosting:** the backend stays in the repository and in CI, **unsupported**. It isn't
  documented as a way to run the released app. Whether to remove it is decided later, after
  model C reaches parity.
- **Domain:** bought later, before the website goes public
  ([website-and-approvals.md](../website-and-approvals.md)).
