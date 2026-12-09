# Security notes

What the code does today, and what it deliberately doesn't yet. See
[authentication.md](authentication.md) for the sign-in design.

## Secrets

| Secret | Where it lives | Never |
| --- | --- | --- |
| Google client secret (old Web client, unsupported backend) | Backend process environment (`GOOGLE_CLIENT_SECRET`) | In desktop code, renderer config, the repo, or logs |
| Google **Desktop** client secret (model C; not confidential per Google, ADR 0010 §5) | Release builds: embedded from the repository secret `HYPERDRIVE_GOOGLE_CLIENT_SECRET`. Development: git-ignored `desktop/.env.local` | The repo, PR/local installer builds (a build check refuses them), URLs, logs, the renderer |
| Database password | `.env` (Compose, git-ignored) and backend environment | Committed |
| HyperDrive access token | Backend: SHA-256 hash. Desktop: main-process memory | Renderer, disk, URLs, logs |
| HyperDrive refresh token | Backend: SHA-256 hash. Desktop: `safeStorage`-encrypted file, or memory-only | Plaintext on disk, renderer, URLs |
| Handoff code | Backend: SHA-256 hash, 60 s, single use. Appears once in the loopback redirect URL | Reusable, logged |
| Google sign-in access/ID tokens | Used transiently by Spring Security during the sign-in callback | Stored or sent to the desktop |
| Google **Drive** access/refresh tokens | Backend database, AES-256-GCM encrypted (`provider_credentials`) | Plaintext at rest, the desktop, the renderer, URLs, logs |
| **Dropbox** access/refresh tokens | Same table and encryption as Drive, separate row per connection | Same as above |
| Dropbox app secret | Backend environment (`DROPBOX_APP_SECRET`) | In desktop code, renderer config, the repo, or logs |
| Local agent secret | Generated per launch in the Electron main process (256 bits); sent once over the agent's stdin; kept in memory by both processes | Command line, environment, files, logs, handshake, renderer |
| Provider listing cursors | Wrapped into AES-GCM continuations bound to account + provider + folder | Returned raw, or accepted for another account |
| Credential encryption key | Backend environment (`HYPERDRIVE_CREDENTIAL_KEY`) | In the database, the repo, or a hardcoded fallback |
| Storage ticket / OAuth state / binding cookie | Backend: SHA-256 hashes. Ticket: 2 min, single use | Reusable, logged |
| Storage PKCE verifier | Backend: encrypted until the callback, then cleared | Plaintext at rest |

**Hashing:** tokens are 256-bit random values, so plain SHA-256 is sufficient (no slow password
hash needed). PKCE verification compares hashes in constant time. The desktop compares the
callback state in constant time.

## Backend

- **Separate filter chains:** browser sign-in (session used only for Spring's OAuth request,
  with the authentication never persisted), bearer-only `/api/**` (stateless, no cookies read,
  CSRF disabled for that reason only), and deny-all for everything else.
- **Validation:** Spring Security's OIDC validation is used unmodified (state, nonce, ID-token
  signature, issuer, audience, expiry). Tests run it against a fake provider that signs real
  RS256 tokens. Wrong signature, audience or nonce are rejected.
- **Request bodies:** request DTOs are validated, and unknown JSON fields are rejected globally.
- **Errors:** responses are sanitized problem documents, never echoing request values; stack
  traces and messages are off.
- **Correlation IDs:** every request gets `X-Correlation-Id`. It's also put on log lines and in
  error bodies. Client-supplied IDs are accepted only if they're well-formed.
- **Rate limiting:** transaction creation, authorize, exchange, refresh and onboarding are
  limited by TCP peer address. The limiter is in memory, single-instance, and capped at 10,000
  tracked clients (it fails closed when full).
- **CORS:** none configured. The renderer can't call the backend at all (`connect-src 'none'`);
  the Electron main process isn't subject to CORS.
- **Cookie:** the session cookie is `HttpOnly; SameSite=Lax`, plus `Secure` when
  `HYPERDRIVE_SECURE_COOKIES=true`. It lasts 10 minutes and carries no authentication.
- **Logging:** `org.springframework.security` is kept at INFO, because DEBUG would log redirect
  URLs containing handoff codes.
- **Startup:** fails when auth is enabled but the Google client ID/secret, public base URL or
  redirect URI are missing or wrong, or when extra scopes are configured.

## Cloud storage (Batch 3)

Details: [google-drive.md](google-drive.md).

- **Separate from sign-in:** a separate client registration, scopes and callback. The storage
  callback runs in the stateless API chain, uses no HTTP session, and can't create, change or
  replace a HyperDrive login.
- **Binding:** each connection attempt is bound to the user, device session, provider and
  expiry. Status and cancel answer only that user and session, with an identical 404 for
  everyone else.
- **Browser leg:** a one-time ticket (hashed at rest, 2 min). The callback is claimed once
  atomically, checked against a hashed `HttpOnly; SameSite=Lax` binding cookie, PKCE-protected,
  and requires a validated ID token and nonce plus the granted `drive.readonly` scope.
- **Ownership before provider calls:** every account and file operation is scoped in SQL to the
  session's user. File IDs are never trusted for authorization.
- **Encryption at rest:** AES-256-GCM via the JDK, with a unique nonce per value, associated
  data bound to account and field, and a key version per row. A failed refresh never overwrites
  stored credentials.
- **Error handling:** 403s are classified (rate limit, quota, scope, permission). Only 401s
  trigger a single refresh-and-retry, and retries are bounded.
- **Logs:** no tokens, file names or emails. Account IDs and error categories only.
- **Rate limits:** connection start 10/min, browser leg 20/min, status polling 60/min, account
  and file APIs 300/min (per address, in memory).
- **Disconnect is local:** it deletes HyperDrive's credentials. It does **not** revoke the
  Google grant, and the UI and docs say so. Google revocation is project-wide (all clients of the
  Cloud project, including sign-in by default), so no automatic Google revocation is offered; see
  [google-drive.md](google-drive.md#why-there-is-no-automatic-google-revocation-checked-2026-11-23).
  This is a public-release compliance item (Google's OAuth policies ask apps to revoke tokens they
  no longer need).

### Dropbox (Batch 4)

Details: [dropbox.md](dropbox.md).

- **Shared protections:** Dropbox uses the same transaction protections as Drive: ticket,
  hashed state, binding cookie, single-use callback, owner-only status, expiry.
- **Bound to its provider:** callbacks are claimed **per provider**, so a Google state can't
  complete a Dropbox attempt. The binding cookie is path-scoped per provider, so parallel
  attempts don't collide.
- **Identity:** `account_id` from `users/get_current_account` must equal the token response's
  `account_id`. Email is never used for identity.
- **No PKCE:** Spring's default PKCE is explicitly removed for Dropbox, and a test checks it's
  absent. Protection comes from the client secret, state, binding cookie and expiry.
- **Read-only scopes:** `account_info.read files.metadata.read files.content.read` (content read
  since Batch 6); no write, sharing or team scopes.
- **Root:** every files call is pinned to the stored root namespace (`Dropbox-API-Path-Root`).
  The namespace is validated as digits before it goes into the header.
- **Continuations:** provider cursors never reach the desktop. Wrapped continuations fail for any
  other account, provider or folder, before any provider call.
- **Disconnect:** local only. `auth/token/revoke` isn't called and nothing claims it was.
- **Revoke access and disconnect (separate, confirmed):** one `auth/token/revoke` call with this
  connection's token (documented to disable that token and its refresh token), then an
  unconditional local disconnect. The outcome is reported as `confirmed`, `failed` or `unknown`;
  credentials are never kept to retry. See
  [dropbox.md](dropbox.md#revoke-access-and-disconnect-separate-action-checkpoint-2026-11-23).

## Local agent (Batch 5)

Details: [local-agent.md](local-agent.md#loopback-threat-model-honest-scope) and
[ADR 0001](adr/0001-local-agent-transport-and-content-boundary.md).

- **Loopback only:** binds to `127.0.0.1` on an OS-assigned port (never `0.0.0.0`, no fixed
  fallback), confirmed on Windows 11.
- **Every request authenticated:** the per-launch bearer secret is compared in constant time.
- **Not reachable from browsers:**
  - `Host` must be exactly `127.0.0.1:<port>`, which blocks DNS rebinding.
  - Any `Origin` header is rejected, and no CORS headers are sent.
  - GET for status; POST only on the three fixed Batch 6 paths, with bounded `application/json`
    bodies of known fields. No query strings, and a bounded worker pool and request time.
- **No dangerous endpoints:** no shutdown, file, environment, path, configuration-write, proxy or
  shell endpoints. Shutdown exists only on the owned stdin channel.
- **Fail-closed bootstrap:** at most 8 KiB, exactly one protocol version, required fields only,
  and a 10 s timeout. The received input is never echoed.
- **The desktop trusts nothing from the child:** it validates the handshake schema, protocol and
  port, builds `http://127.0.0.1:<port>` itself, requires an authenticated health check before
  showing Ready, and buffers child output with a bound and secret redaction.
- **Ownership:** `spawn` with `shell:false` and an argv array. The desktop kills only the
  `ChildProcess` it spawned, never by name, and never attaches to an existing service on a port.
- **Renderer:** receives status only (state, version, uptime, capabilities, an error code),
  never the port, secret, paths or spawn parameters.
- **Not a sandbox:** malware already running as the same Windows user can still reach the agent
  (for example by reading process memory). That's inherent to desktop software.

## Provider-read delegation (Batch 6)

Details: [ADR 0002](adr/0002-provider-access-token-delegation.md) and
[local-agent.md](local-agent.md#bounded-read-contract-batch-6).

**Backend** (`POST /api/v1/accounts/{id}/read-credentials`):
- **Checks run first:** the HyperDrive session and completed onboarding, account ownership (404
  for others), connection status (409 `account_needs_reconnect`) and the stored content scope
  (409 `content_permission_missing`). All run **before** any refresh or provider call.
- **What's returned:** only the access token, its provider expiry and, for Dropbox, the root
  namespace ID. The refresh token never leaves the backend. Scopes are never silently added.
- **Delivery:** `Cache-Control: no-store` with `Pragma: no-cache`, and a per-user rate limit
  (default 30 per minute).
- **Audit and debugging:** an audit log line records user, session, account, provider and expiry,
  never the token. There is no token-debug endpoint.

**Desktop main process:**
- **Handling the token:** it never stores the token. It passes it to the agent and keeps only
  the opaque handle, bound to the agent `instanceId` (a restart invalidates it).
- **Renderer bridge:** preload and the renderer receive only diagnostic facts (sizes, time,
  SHA-256, an error code). Never tokens, handles or bytes.
- **Re-delegation:** after `credential_rejected`, `credential_expired` or `unknown_credential`,
  it re-delegates **once** per read, single-flight per account.
- **Cleanup:**
  - Disconnect clears that account's credential in the agent. Sign-out and session expiry clear
    all of them.
  - If a clear can't be confirmed, the main process restarts its agent, so no unmanaged
    authenticated agent keeps the token.
- **Backend URL:** `HYPERDRIVE_BACKEND_URL` must be `https`, unless it is loopback
  (`127.0.0.1`, `localhost` or `[::1]`) for development. TLS validation is never disabled.

**Agent:**
- **Storage:** credentials are kept in memory only (no disk), at most 32, one per account. Each is
  retained ≤ 20 min and never past provider expiry, and expired ones are refused.
- **Provider calls:** fixed provider endpoints, redirects refused, response-size and
  `Content-Range` validation, and no decompression.
- **No leakage:** tokens never appear in URLs, arguments, logs or error bodies.

**Honest limits:**
- **Not file-scoped:** a delegated token is **account-wide** at the provider, not limited to one
  file. HyperDrive can't narrow Google or Dropbox tokens.
- **No provider revocation:** clearing the agent doesn't revoke the token at the provider. It
  stays valid until the provider's own expiry.
- **No zeroization:** Java strings and Node buffers can't be reliably zeroized, and HyperDrive
  doesn't claim zeroization.

## Local chunk cache (Batch 7)

Details: [cache.md](cache.md) and [ADR 0003](adr/0003-cache-consistency-and-key-lifecycle.md).

- **Encryption:** every cached chunk is AES-256-GCM encrypted with a fresh random nonce, using JDK
  primitives only.
  - The authenticated data binds the chunk's identity (user, account, provider, file, enforced
    revision, size, chunk index, through an HMAC tag) and its length.
  - Tampered, renamed, truncated or wrong-key chunks are rejected and refetched. Plaintext is never
    written; temp files are ciphertext.
- **Key:** a random 32-byte key per HyperDrive user, created and persisted only by the Electron main
  process, wrapped by `safeStorage`. It's sent to the agent over the authenticated loopback
  channel and kept in memory there. It never reaches preload, React or logs.
  - **No OS protection → no disk cache.** There's no plaintext fallback.
  - **Verified live on Windows (2026-11-23):** creation, recovery after restart, and replacement of
    a corrupt, truncated, missing or foreign-profile key file with the real `safeStorage`; see
    [live-verification.md](live-verification.md#6-windows-key-protection-live-result-2026-11-23).
  - **Threat model:** `safeStorage` on Windows uses a key protected by DPAPI for the current
    Windows user. It protects against offline disk access, other Windows users and copying the
    files elsewhere. It does **not** protect against software running as the same Windows user.
- **Names:** file and directory names are HMAC/SHA-256 tags. No file names, emails, provider IDs,
  tokens or handles appear on disk.
- **Isolation:** cache keys include user, account and enforced revision, so entries are never
  shared across users, account connections or versions.
- **Cleanup** (what is deleted, precisely):
  - **Clear cache:** deletes the user's encrypted chunk files. The key is **kept** (it's the
    user's key for every account), so this is file deletion only, not cryptographic erasure.
  - **Disconnect one account:** deletes that account's encrypted chunk files. The key is **kept**
    for the user's other accounts. If the agent can't confirm, the purge is persisted and retried
    at the next cache session, also after an app restart. Until then those files remain
    decryptable by the retained key, though they can't be served (the account's id is gone).
  - **Logout / session expiry:** deletes the user's chunk files **and** the wrapped key file, and
    the agent forgets the key. Files that couldn't be deleted can't be decrypted with any key the
    app still holds, and are deleted at the next session. Copies of the wrapped key in backups of
    the profile aren't controlled by HyperDrive. Transient phases ("checking", backend
    unavailable) purge nothing.
  - **App restart:** nothing is deleted; the wrapped key and encrypted chunks persist, and the key
    is handed to the new agent process.
  - Generation counters and the desktop's per-account epochs stop in-flight fetches, delegations
    and reads from publishing or restoring access after any of these.
- **Not secure erasure:** deleting files doesn't overwrite disk blocks (SSDs, backups, journals).
- **Not an access check:** a cache hit doesn't ask the provider whether access is still allowed. It
  still needs a signed-in session, a connected account and a valid delegated credential (retained
  at most 20 minutes, re-issued only by the backend for a connected, owned account). Each
  diagnostic read also fetches fresh metadata through the backend first.
- **Renderer bridge:** IPC exposes only status counters, the budget setter (validated) and clear.
  It never exposes paths, keys or arbitrary deletion.

## Virtual drive (Batch 8)

Details: [virtual-drive.md](virtual-drive.md) and
[ADR 0004](adr/0004-vfs-transport-and-scoped-metadata-authorization.md).

- **What the VFS process holds:** the agent's loopback port and a per-mount **capability** only.
  Never provider tokens, HyperDrive session or refresh tokens, cache keys, the agent's launch
  secret or the backend grant. Verified in tests (desktop, agent) and by the real-mount check.
- **Capability:** 256-bit, created per mount by the agent, hash-only storage, constant-time
  comparison, delivered on the VFS's stdin (bounded 4 KiB bootstrap; never arguments,
  environment, files, logs, events or React). Accepted only on `/local/v1/vfs/session|accounts|list`,
  where the launch secret is refused. Revoked on unmount, logout, quit, remount or agent restart;
  the VFS's 10 s heartbeat turns revocation into an unmount.
- **Backend metadata grant:** `hdm_`, 256-bit, SHA-256 at rest (`metadata_grants`), 15-minute
  TTL, one per device session, deleted on logout/session revocation. Its principal has only
  `METADATA_READ`, required by `/api/v1/vfs/**` and accepted nowhere else; session tokens are
  refused there. It can't delegate credentials, change accounts, revoke, or reach any other API.
  Rate-limited per address (`vfsBrowse`, 600/min; issuance shares the read-credentials bucket).
- **Ownership:** the VFS endpoints reuse the app's owner-checked services; another user's account
  id is 404. Responses omit emails, display names, hashes and provider cursors.
- **No proxying:** the agent calls exactly two fixed backend routes on an origin validated at
  mount time (https, or http to loopback only); redirects refused; bounded sizes.
- **Process ownership:** spawned with `shell:false` and no arguments from a trusted path
  (development build or an absolute `HYPERDRIVE_VFS_EXE`); strict event parsing; 30 s startup
  limit; only the owned child is killed, never by name; other WinFsp filesystems untouched.
- **Mount safety:** an occupied drive letter is refused (checked by the desktop and by the VFS),
  never replaced. Read-only volume and a read/execute-only security descriptor.
- **Explorer:** "Open in Explorer" opens only the confirmed mount root computed in the main
  process; the renderer supplies no path.
- **Limits:** metadata in Explorer can be ~30 s stale; mounted metadata doesn't prove current
  permission at the provider beyond the backend's listing at fetch time.

## Mounted content reads (Batch 9)

Details: [virtual-drive.md](virtual-drive.md) and [ADR 0005](adr/0005-mounted-content-reads.md).

- **Data path:** provider → agent → VFS → Windows. File bytes never reach the backend, Electron
  IPC or React, and are never base64 in JSON. No plaintext temporary files: the only content
  persisted is the Batch 7 encrypted cache, with unchanged eligibility.
- **Read handles:** `hdf_`, 256-bit random, returned once to the VFS, stored by the agent only as
  SHA-256 in memory, never logged. A handle is bound to the mount generation, account, provider,
  file id, size and (Dropbox) revision taken **from the backend**, never from the VFS. Every read
  also needs the current mount capability and an unexpired backend grant, so a handle is never
  more useful than its mount session. Max 256 per mount. Unknown/stale handles: `410`.
- **Ownership:** OpenRead calls the grant-scoped, owner-checked
  `GET /api/v1/vfs/accounts/{id}/files/{fileId}`; another user's account or file answers 404.
  The response carries no name, hash, path or token.
- **What the VFS still never holds:** provider or HyperDrive tokens, the grant, cache keys,
  credential handles (`hdh_`), the launch secret, URLs or paths. It sends only account id, provider
  file id, expected size, handle, offset and length. Tested in native and real-mount checks.
- **Credential renewal:** the agent can only *ask*; Electron main decides, using its own signed-in
  session and the existing delegation route (ownership, status and content-scope checks
  unchanged). Installs are bound to the mount generation and refused for older ones; requests can't
  be answered for accounts the agent didn't ask about. Stopping the pump (unmount, logout,
  disconnect, quit, agent restart) drops credentials obtained afterwards. The agent never holds a
  refresh token; permission errors never trigger renewal; repeated rejections back off.
- **Replaced credentials:** a new delegation for an account no longer cancels reads already using
  the previous token (Batch 9 change); clearing the account (disconnect, logout) still cancels all
  of them.
- **Bounded failure:** 45 s per agent read (including ≤ 20 s renewal wait), 4 VFS content requests
  at once, all-or-nothing reads, sticky permanent failures, unmount cancels in-flight reads.
  Tested: unmount with a read outstanding, killing the VFS, killing the agent.
- **Provider tokens after Disconnect:** deleted locally, **not** revoked at the provider; usable
  there until they expire.

## Desktop

- **Electron hardening (Batch 1):** sandbox, context isolation, no Node in the renderer, strict
  CSP, navigation, pop-ups and permissions blocked.
- **IPC:** handlers answer only the app's own window, main frame, at the trusted renderer URL.
  Payloads are validated (`completeOnboarding` accepts exactly `{ username: string }`), and every
  other channel takes no arguments.
- **System browser:** `shell.openExternal` is reachable only from main-process sign-in and
  storage code, and only for `<trusted backend origin>/api/v1/auth/desktop/authorize/<uuid>`
  or `<trusted backend origin>/api/v1/storage-connections/{google|dropbox}/authorize/hds_<ticket>`
  for the provider requested. Each check runs twice.
- **Storage IPC:** account and transaction IDs must be UUIDs, and `provider` must be one of the
  enum values. File IDs must match the Drive or Dropbox ID alphabet. Directory locators must be
  bounded and free of control characters (the backend validates them per provider), and
  continuations must be bounded printable ASCII. Unknown keys are
  rejected. The main process only polls attempts it started, and every response is re-parsed
  field by field, so no token-shaped value can reach the renderer.
- **Loopback listener:** bound to `127.0.0.1` on an OS-assigned port. It accepts only
  `GET /callback` with `Host: 127.0.0.1:<port>` (DNS-rebinding guard) and the exact state. Stray
  requests are refused without ending the attempt. It closes on success, cancel, timeout (5 min)
  or a new attempt.
- **Refreshes:** single-flight. The access token is refreshed 30 s before expiry.

## Batch 10 review

Findings and the dependency scan are in [verification.md](verification.md#security-review-batch-10).
One process-ownership fix: a forced agent stop now ends the owned child's **process tree** by PID
(the Oracle `javapath` launcher otherwise left the real JVM running); nothing is ever terminated
by name. DPAPI (via Electron `safeStorage`) was tested live: it protects the cache key against other
Windows users and offline disk access, **not** against software running as the same Windows user.

## Known limitations

- **Cached content and revoked access:** a chunk cached before access was revoked at Dropbox can
  still be served until the account is disconnected, the user logs out or the entry is evicted.
  Hits don't contact the provider.

- **Delegated tokens outlive local cleanup:** see
  [Provider-read delegation](#provider-read-delegation-batch-6). Malware running as the same
  Windows user can copy a delegated token from process memory and use it account-wide until it
  expires at the provider.
- **Provider reads not verified live:** they are tested only against local mock provider
  servers and (Batch 9) a deterministic fixture provider on a real WinFsp mount. Real Google and
  Dropbox range behavior, error bodies and redirects are unverified.
- **Google content consistency:** mounted Google reads detect size changes but not same-size
  modifications between ranges; a long-open file could mix versions.
- **Opening a file can cause downloads:** other software (for example real-time antivirus) may read
  a file when it is opened; those reads reach the provider like any other.

- **Agent orphans:** closed in Batch 17. The agent watches the app's process (`parentPid` in the
  bootstrap) and stops when it exits; a stop that hangs for 15 s ends the agent's process. Tested
  with a real separate parent process (`ParentWatchTest`; control: fails without the watch). Not a
  Windows Job Object: a process that is itself frozen by the OS can't watch anything, but then it
  also holds no network or provider activity.
- **Local log (Batch 17):** one redacted log file per Windows user, readable by that user (like the
  rest of `%APPDATA%`). Lines are filtered for tokens, codes, emails, paths and long opaque values
  before writing and again before copying; nothing is uploaded. See
  [ADR 0013](adr/0013-local-diagnostics-log.md).

- **Live sign-in only partly verified:** connecting Google Drive and Dropbox from the app, mounting H: and opening
  files passed live on 2026-12-01 (owner-reported; [sign-in.md](sign-in.md#live-results)). Disconnect, Dropbox revoke,
  Google manual revoke and the 7-day refresh-token expiry have not been run live yet. Automated tests use fake
  providers. See the manual QA checklists.
- **Forwarded connection links:** an attacker who sends a victim their own storage authorize
  link (within its 2-minute ticket lifetime) could get the victim to grant Drive access to the
  **attacker's** HyperDrive account, if the victim approves Google's consent screen. The binding
  cookie doesn't prevent this, because the victim's browser starts the flow itself. A
  loopback-confirmation step (like sign-in's) would close this gap; it is not implemented.
- **Restricted scope:** `drive.readonly` is a Google restricted scope. The app is unverified and
  not security-assessed, so it isn't fit for public distribution.
- **Same-user local processes:** anything running as the same Windows user can read the
  `safeStorage` file's ciphertext. It can't decrypt it outside that user's DPAPI context, but
  malware running as you can still impersonate the app. This is inherent to desktop apps.
- **Loopback interception:** a local process could race to read the loopback redirect. It still
  can't redeem the handoff code without the PKCE verifier, which never leaves the main process.
- **Not production-hardened:** there is no proxy support (`X-Forwarded-*` is ignored, so
  public deployments behind a proxy would rate-limit by proxy IP and build wrong URLs), no
  HTTPS termination, no multi-instance rate limiting, and no audit log. Deployment hardening is
  future work.
- **Session lifetime:** sessions are an absolute 30 days (no sliding renewal). There is no
  "sign out all devices" UI yet.
- **Development builds only:** builds are unsigned (no code-signing certificate). Batch 18 adds an
  unsigned Windows installer ([installer.md](installer.md)).

## Streaming buffer and read-ahead (Batch 10.5)

- New plaintext exposure: decrypted file bytes in the agent's Java heap, up to the configured total
  (default 256 MiB), for open read handles only. No new disk storage. Java can't guarantee zeroization
  (best-effort zeroing on drop; GC copies may remain until reuse) and Windows may page heap memory
  to the page file, as for any process. Not presented as secure memory.
- Scope: one buffer per agent read handle, so per user, mount generation, account and file version.
  Dropped on close, unmount, logout, disconnect, agent restart, generation change and settings
  change. A detected remote change fails the handle; buffered bytes are never served across versions.
- Unchanged: Google never persisted; Dropbox persistence only revision-proven; the VFS, Electron and
  React receive no tokens or keys; Electron/React receive no file bytes (only byte counters).
- Settings come only through the admin route (launch secret; the mount capability is refused) with
  strict field and bound validation in the desktop IPC layer and again in the agent.
- Abuse limits: bounded memory, bounded read-ahead concurrency, no read-ahead for random access or
  past EOF, account back-off honoring Retry-After, no read-ahead retries.

## Shared Google buffers and tail prefetch (Batch 10.7, ADR 0008)

- **Shared buffers are not a cache:** plaintext stays in the agent heap, only while at least one
  handle of that file is open, never across mount generations (users), accounts or files, and never
  handed to an open whose size or modified time differ. ≤ 32 shared buffers, within the existing
  byte limits; cleared on logout, disconnect, unmount, agent restart and credential loss.
- **Tail prefetch:** fetches at most 1 MiB (Google) or one 4 MiB chunk (Dropbox, cached under the
  unchanged revision-proof rules) once per open of a recognized video; rate limited per file and
  account; cancelled on close; can be switched off in Settings. The type is derived from the listed
  extension; names are not stored or logged.

## Faster open and first bytes (Batch 10.6, ADR 0007)

- **Metadata reuse at open:** the agent keeps the backend's own owner-checked listing values
  (provider, kind, size, revision, downloadable) for 30 s, in memory, per mount generation and
  account; no names are kept. Never shared across generations (users), accounts or files; dropped on
  unmount, new mount, disconnect, and per file on a size mismatch, `file_changed` or `not_found`.
  The backend listing adds only `providerRevision` and `canDownload` (already returned by the
  single-file route); no names, hashes, paths or tokens were added.
- **Early answers:** bytes are answered while a provider response is still arriving only after its
  headers passed every check (status, exact Content-Range, total size, Dropbox revision proof). The
  encrypted cache still admits only complete, revision-proven chunks. A response failing later never
  alters bytes already answered (they were the validated prefix of the pinned version).
- **Read-ahead:** starts earlier (offset 0 or one tight continuation) with a 1 MiB window that grows
  with consumption; same concurrency limits, back-off and EOF bound; isolated reads fetch nothing
  ahead. Tail prefetch was not implemented.
- **Chunk fills after close:** up to 2 Dropbox chunk fetches an application started may finish into
  the encrypted cache after their handles closed (same admission, same per-user/account key, purge
  generation checks unchanged); cancelled on unmount, new mount, disconnect and logout.

## Faster seeks, Google cache, warm connections (Batch 25, ADR 0015)

- **Google chunks in the encrypted cache (owner-approved rule change):** same encryption, keys, budget,
  purge and per-user/account isolation as Dropbox chunks. A Google chunk is stored only after a
  `files.get` that **started after** its last byte arrived reports the same `headRevisionId`, size and
  `canDownload`; any failure means "not stored". Residual risk (stated in ADR 0015): a same-size upload
  that is deleted again while a chunk downloads could store that upload's bytes under the earlier
  revision. A cache hit is still not an access check (as for Dropbox, see above).
- **Warm-up requests:** at a file open after 20 s of provider idleness the agent sends 2 requests to the
  provider's content host with **no Authorization header, no file id, no range and no Dropbox argument**,
  and discards the 4xx error body. They carry nothing about the user; a test asserts it
  (`ProviderReaderWarmTest`, `DirectMountApiTest`). Idle provider connections are kept up to 120 s.
- **Reads from the player's position:** a streaming read inside an uncached chunk is fetched from its
  offset with the same checks (Dropbox `rev:` pinned and confirmed) and not cached. Dropbox handles of
  the same file and revision share one memory buffer (ADR 0008 rules; revision is part of the key).
- **Memory:** read-ahead defaults raised to 48 MiB (128 MiB per file, 384 MiB total); plaintext stays in
  the Java heap and is dropped on close, as before.

## Batch 11 review (2026-11-29)

Scope: the read path end to end (VFS ↔ agent IPC, agent → provider, names and paths, cache,
credential renewal, lifecycle), the backend and Electron, including the Batch 10.6/10.7 code.
Evidence labels: **mock** (unit/integration tests), **fixture** (real mount, fake provider),
**live** (real providers), **code** (reviewed, no execution).

| ID | Severity | Component | Finding | Status |
| --- | --- | --- | --- | --- |
| SEC-01 | Medium | Backend | No persistent audit trail: Disconnect deletes the account row and logs went only to the console, so the 2026-11-28 Disconnect could not be attributed beyond the device session. | **Fixed**: `audit_events` (V5 migration), `audit/AuditLog.java`, hooks in `SessionService`, `StorageConnectionService.complete`, `ConnectedAccountController`; pruned after 180 days; test `AuditEventsTest` (mock, PostgreSQL) |
| SEC-02 | Medium | VFS (native) | Control Flow Guard and CET shadow-stack compatibility were off (`dumpbin`: no CF function table, no CET flag). | **Fixed**: `/GS /sdl /guard:cf` + `/guard:cf /CETCOMPAT /DYNAMICBASE /HIGHENTROPYVA /NXCOMPAT` in `vfs/CMakeLists.txt`; verified with `dumpbin` (CFG on, 53 guarded functions, CET compatible); 43 native tests pass |
| SEC-L1 | Low | VFS names | No Unicode normalization: names differing only in NFC/NFD both appear and can look identical (`vfs/src/core/naming.cpp` `SanitizeComponent`). Spoofing only; no traversal (separators and `:` are replaced). | Documented |
| SEC-L2 | Low | Agent | Data/cache directories rely on the inherited profile ACL (user, SYSTEM, Administrators — verified) instead of an explicit ACL (`agent/.../DataDirectoryLock.java:35`). Contents are encrypted and the key is DPAPI-wrapped. | Documented |
| SEC-L3 | Low | Backend | An exception message is logged when a Drive grant identity is rejected (`GoogleDriveConnectionCompleter.java:78`); today it is a claim-validation message, not token material, but logging library messages is fragile. | Documented |
| SEC-L4 | Low | Desktop | Electron fuses (RunAsNode, NODE_OPTIONS, ASAR integrity, cookie encryption) are not configured; only matters for packaged builds. | **Fixed in Batch 18** (installer builds): RunAsNode, NODE_OPTIONS and `--inspect` off, app only from the integrity-checked `app.asar`, cookie encryption on. `grantFileProtocolExtraPrivileges` stays on (the `file://` ES-module renderer needs it; turning it off needs an `app://` protocol) ([installer.md](installer.md#electron-fuses-securitymd-sec-l4)) |
| SEC-L5 | Low | VFS (native) | Spectre mitigations (`/Qspectre`) not enabled: the Spectre-mitigated MSVC libraries are not installed on the build machine, so it was not verified. | Documented (open) |
| SEC-L6 | Low | Agent | The loopback API has no back-off after failed authentication (`LocalApiServer.java:166`); secrets are 256-bit, so guessing is infeasible; a local flood is bounded by 16 workers / 32 queued. | Documented |
| SEC-L7 | Low | Backend | Rate-limit buckets are keyed by path and remote address (`RateLimitFilter.java`); behind a reverse proxy all clients would share one address. Loopback-only default today. | Documented (configure before any non-loopback deployment) |
| UX-L1 | Low | Agent / desktop | The drive card kept the last read issue (and the last renewal failure) for the agent's lifetime, e.g. a network error long after reads had recovered. | **Fixed**: shown only while current (no later successful read, at most 2 min; a successful renewal clears the renewal failure) in `VfsReadService.stats` / `CredentialBroker`; counters kept; test `aReadProblemIsShownOnlyUntilAReadSucceedsAgainOrTwoMinutesPass` |

Checked without findings (code review unless marked): loopback-only bind, Host/Origin checks,
constant-time secret and capability compare, JSON body limit 16 KiB, no queries/chunked bodies,
capability replaced per mount generation, read handles bound to a generation (`LocalApiServer.java`,
`MountRegistry.java`, `VfsReadService.java`); VFS: redirects/cookies/auth disabled in WinHTTP,
binary body capped at the requested length, echoed offset/length/EOF validated
(`winhttp_transport.cpp`, `agent_client.cpp:131-152`); agent → provider: fixed endpoints, JDK TLS
defaults, no redirects, token charset `[\x21-\x7e]{16,4096}` (no header injection), exact
`Content-Range`/size/encoding checks, extra bytes rejected (`ProviderReader.java`,
`CredentialRegistry.java:89`); cache: AES-256-GCM, random 96-bit nonce per write, AAD binds
user/account/provider/file/revision/size/index, tag failure removes the chunk
(`CacheCrypto.java`), key-protection check 11/11 (fixture, real DPAPI); logs: ids and codes only,
agent output redacted (`output-buffer.ts`); backend: deny-by-default chains, grant-only VFS routes,
no CORS, errors without internals (`application.yaml` `server.error`), parameterized SQL, loopback
bind for backend/PostgreSQL/Redis (verified with netstat); Electron: `sandbox`,
`contextIsolation`, no `nodeIntegration`/webview, navigation/redirect allowlist, new windows
denied, permissions denied, strict production CSP, IPC accepted only from the trusted main frame,
`openExternal` allowlists, single instance, no protocol handler (`desktop/src/main/index.ts`).
Lifecycle (logout/disconnect/unmount/agent or VFS or desktop crash, orphans, handle invalidation):
covered by fixture checks (reliability 21/21, content 44/44) and one unplanned live sign-out
during reads; the remaining live runs are in verification.md (Batch 11 live checks).
