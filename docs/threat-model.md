# Threat model (Batch 11)

Scope: one Windows PC running the HyperDrive desktop app, the local agent and the virtual drive;
a self-hosted backend with PostgreSQL; Google Drive and Dropbox as read-only sources. The product
is **read-only**: nothing is written to a provider.

> **Out of date since Batch 14 (release model C):** the app has no backend, and provider refresh tokens live on
> the PC under DPAPI ([ADR 0010](adr/0010-local-sign-in-and-token-storage.md)), so adversary 6 is gone and adversaries
> 1, 4 and 5 also apply to those tokens. Since Batch 25 the cache also holds Google Drive chunks
> ([ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md)). A full revision is still to be done.

## Assets

| Asset | Where | Protection |
| --- | --- | --- |
| HyperDrive refresh/access tokens (`hdr_`, `hda_`) | Desktop main process; hashes in the DB | Electron `safeStorage` (DPAPI) at rest; only SHA-256 hashes in the DB; rotation with replay detection |
| Provider refresh tokens | Backend DB only | AES-256-GCM with the operator's key, bound to account id and field |
| Short-lived provider access tokens | Backend → desktop main → agent memory | ≥ 5 min validity, never logged, never in the VFS or renderer |
| Metadata grant (`hdm_`), mount capability (`hdv_`), read handles (`hdf_`), agent launch secret | Agent memory; VFS gets only `hdv_`/`hdf_` | 256-bit random, stored as hashes, constant-time compare, bound to one mount generation |
| Cloud file bytes | Provider → agent → VFS → Windows; optionally the encrypted cache | Never through the backend or renderer; memory buffers (Batch 10.5/10.7); disk only AES-GCM encrypted, revision-proven Dropbox chunks |
| Cache key | `%APPDATA%\HyperDrive\cache-keys` | DPAPI-wrapped, per Windows user and HyperDrive user |
| Audit trail | Backend DB `audit_events` | Ids, types, outcomes only; 180 days |

## Adversaries and what happens

### 1. Local malware running as the same Windows user
**Can:** read everything the user can: DPAPI-unwrap the cache key and session tokens, read the agent's
memory (buffered plaintext, access tokens), call the agent's loopback API after reading its secret from
the desktop process, read the mounted drive. **Mitigations:** none beyond Windows itself — documented as
out of scope in SECURITY.md. We avoid making it easier: no secrets on command lines or in environment
variables (stdin bootstrap), no plaintext temp files, logs redacted, loopback API requires 256-bit
bearer secrets, provider endpoints are fixed in code (can't be redirected by environment variables).

### 2. Another local Windows user (no admin)
**Cannot** read `%APPDATA%\HyperDrive` (profile ACL: the user, SYSTEM and Administrators only —
checked 2026-11-29), cannot unwrap DPAPI keys, cannot see the mounted drive's contents through the
agent: the loopback ports are reachable by any local user, but every route needs the launch secret
or a mount capability (256-bit, constant-time compare; Host and Origin checks block browser-based
DNS-rebinding). The backend (127.0.0.1:18080) and PostgreSQL (127.0.0.1:55432) listen on loopback
only and need their own credentials. **Residual:** they can probe the loopback ports (denial of service
by connection flooding is possible but bounded by the agent's 16-worker / 32-queue limit).

### 3. A malicious or compromised provider response (or a network attacker)
TLS is verified by the JDK defaults (no custom trust managers); redirects are never followed (the
token can't be sent elsewhere); bodies must match the requested range exactly (`Content-Range`, total
size, `identity` encoding; more bytes than requested = error; fewer = truncated error); Dropbox reads
are pinned by `rev:` and the cache admits a chunk only when `Dropbox-API-Result` proves that revision;
provider-supplied names are sanitized by the VFS (invalid characters, trailing dots/spaces, reserved
device names, length, case collisions; no traversal or alternate streams via names). **Residual:**
a provider can serve wrong bytes for an unpinned Google read of the right size (Google can't pin
versions); names that differ only in Unicode normalization can look identical (SEC-L1).

### 4. A stolen cache directory (copied without the Windows account)
Every chunk is AES-256-GCM with a random nonce under a key derived from a 32-byte random key that is
DPAPI-wrapped for that Windows user; file names are HMAC tags, not provider ids or names. Without the
user's DPAPI secrets the copy is unreadable and can't be tampered with undetected (tag failure →
removed and refetched, never served). **Residual:** sizes and counts of cached chunks are visible.

### 5. A stolen laptop
**Powered off with disk encryption (BitLocker):** nothing readable. **Without disk encryption:** an
attacker with offline disk access and the user's password (or a way to obtain the DPAPI master key)
can decrypt the cache and session tokens like any DPAPI data; without them, as in 4. **Unlocked session:**
equivalent to adversary 1. Response: sign out remotely is not available yet; the operator can revoke
the device session in the backend, and the user can revoke provider access in Google/Dropbox.

### 6. A compromised backend
The backend holds the users' encrypted provider refresh tokens and the key (operator configuration),
so a compromised backend **can read users' cloud files** and impersonate sessions. It never receives
file bytes in normal operation, but it doesn't need them. Mitigations: self-hosting (each user trusts
only their own operator), loopback-only default binding, no secrets in logs or error responses,
parameterized SQL, rate limits on public and token-issuing routes, audit trail of security events.
Users should revoke access at the provider if they suspect compromise.

## Findings of Batch 11

See [security.md](security.md) "Batch 11 review" for the findings table (SEC-01 fixed; Low items
documented).
