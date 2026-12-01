# Batch 13 findings: what the code does today (read-only audit, 2026-12-01)

Method: I read the code and the migrations on `main` at `4a394a3` (branch `batch-13-design`). No
code was changed or run for this audit. Line numbers refer to that commit. Behaviour claims rest
on the code plus the tests that already exist; this batch did not re-run them. The last runs were
in Batch 12, on GitHub CI and locally.

## 1. Does the backend (Spring Boot) store file listings or file metadata?

**File listings and per-file metadata: not stored.** Found:

| Evidence | What it shows |
| --- | --- |
| `backend/src/main/resources/db/migration/V1…V5` | The only tables are `users`, `auth_identities`, `device_sessions`, `superseded_refresh_tokens`, `access_tokens`, `login_transactions` (V1), `connected_accounts`, `provider_credentials`, `storage_connection_transactions` (V2/V3), `metadata_grants` (V4) and `audit_events` (V5). **No table for files, folders, names, sizes or listings.** |
| `V2__storage_connections.sql:4` | Comment: "Drive file listings are NOT stored; they are fetched on demand." |
| `backend/.../storage/files/StorageFilesService.java:59`, `:108` | `list(...)` resolves the account and calls the provider's `FileBrowser` live on each request |
| `backend/.../vfs/VfsMetadataController.java:95`, `:107`, `:123` | Account, listing and single-file metadata answers are sent with `Cache-Control: no-store` |
| `backend/.../storage/files/ContinuationCodec.java:16` | Paging cursors are encrypted and handed to the client, not stored server-side |
| Search for `@Cacheable`, Caffeine and cache maps in `backend/src/main/java` | No in-memory listing cache found. This was a text search, not proof of absence. |

**What the backend does store about the user and accounts** (these are not file metadata, but the
privacy policy and the model-C migration need them):

- `users` (V1:5-23): display name, contact email, username.
- `auth_identities` (V1:26-33): Google issuer + subject.
- `connected_accounts` (V2:10-27, V3:15-23): per connected account, the provider account id,
  display name, **provider email**, root folder or namespace id, granted scopes, status,
  timestamps and last error code.
- `provider_credentials` (V2:33-41): provider access and refresh tokens, **AES-256-GCM
  encrypted**.
- `audit_events` (V5): event type, ids and outcome only. No names, emails or tokens.
- Logs: a provider failure logs the account UUID and provider, but no file names
  (`StorageFilesService.java:140`).

**In the agent (not the backend):** `vfs/RecentMetadata` (ADR 0007) keeps listing/open metadata
**in memory for 30 s**. It is never written to disk.

**Not verified:** what PostgreSQL itself keeps (WAL, backups) and what a reverse proxy might log.
Neither applies to model C, where the backend isn't shipped.

## 2. Impact on model C

- Today the backend's job is sign-in, token custody and refresh, listing and metadata, and
  metadata grants. Under model C all of these move to the PC (ADR 0010). The listing code to port
  is `backend/.../storage/provider/google/GoogleDriveBrowser.java` and
  `.../dropbox/DropboxBrowser.java`.
- No stored listing data needs migrating. Users of a self-hosted build would reconnect their
  accounts in the model C app (tokens can't be moved out of the backend database, by design).

## 3. Cache limit and clear-cache

**Both exist as described in [cache.md](cache.md).**

| Feature | Evidence |
| --- | --- |
| Default 5 GiB, min 256 MiB, max 1 TiB, 0 = off (agent) | `agent/src/main/java/com/hyperdrive/agent/read/ChunkStore.java:48-50` (constants), `:60` (validation) |
| Same bounds (desktop) | `desktop/src/shared/cache.ts:5-14`; IPC validation `desktop/src/main/ipc-validation.ts:124`; UI check `desktop/src/renderer/src/CachePanels.tsx:167-170` |
| Setting persisted | `desktop/src/main/storage/cache-settings.ts:50-62` (`cache-settings.json`, invalid → default) |
| Budget route | `agent/.../Agent.java:175` (`/local/v1/cache/budget`), handler `:526-537`; `ChunkCache.setBudget` `ChunkCache.java:128` |
| LRU eviction, pinned entries protected | `ChunkStore.java:38-39` (contract), `:204` (pin), `:248` (reserve + evict) |
| Clear cache (UI with confirmation) | `CachePanels.tsx:150` ("Settings: cache size limit and Clear cache (with confirmation)"), `:189` (call), `:241-253` (confirm UI) |
| Clear cache (agent) | `Agent.java:176` (`/local/v1/cache/clear`), handler `:539-555`; `ChunkCache.clear` `ChunkCache.java:119` |
| Logout deletes cache + key | `desktop/src/main/storage/cache-coordinator.ts:220` (`/local/v1/cache/session/end`), `:226` (key removal); `cache-key-store.ts:53-54`; agent `ChunkCache.endSession` `ChunkCache.java:109` |
| Encryption, no tokens in cache | `agent/.../read/CacheCrypto.java:50-67` (tag inputs: user, account, provider, file id, revision, size, index; no token) |

**Gaps found (inputs for ADR 0011):**
- **No free-disk-space check.** A search for `getUsableSpace`, `getFreeSpace` and `statfs` in
  `agent/src/main` and `desktop/src/main` finds nothing. The cache respects its own limit, not
  the disk's free space.
- **The cache folder isn't configurable.** The agent data dir is
  `join(userData, 'agent')` (`desktop/src/main/agent/launch-config.ts:44`), and the cache is
  `dataDir/cache` (`Agent.java:163`).
- **The cache is in Roaming AppData.** `userData` is Electron's `app.getPath('userData')`
  (`desktop/src/main/index.ts:308`), which is `%APPDATA%` (Roaming) by Electron's default. That
  default is not re-checked in this batch: **UNVERIFIED** here, but it matches the observed live
  path `%APPDATA%\HyperDrive\agent\cache\v1`.
- **No uninstall cleanup** (no installer yet).

## 4. Not verified in this batch

- Google: whether a Desktop client accepts any loopback port without registration, and whether
  the token request needs the client secret.
- Dropbox: `127.0.0.1` vs `localhost`, port matching, and custom URI schemes.
- Google: whether any security-assessment exemption exists when restricted data stays on the
  device (the exemptions page lists none), and the assessment's cost.
- Dropbox: per-app rate limits and production review turnaround.
- CI status on `main` for `8d39259…4a394a3`: the GitHub API limit was used up when checked
  (0 of 60 remaining).

## 5. Open decisions for the owner

1. Cache size: default, minimum, maximum (proposal: keep 5 GiB / 256 MiB / 1 TiB, plus Off).
2. Encrypt the cache at rest? (Proposal: yes, keep it.)
3. Keep self-hosting supported? (Proposal: keep in the repo, unsupported; decide removal later.)
4. Buy the domain now or before Google verification? (Proposal: before the website goes public,
   see [website-and-approvals.md](website-and-approvals.md).)
5. Below the minimum supported version: warn only (proposal) or block?
6. Google revoke: stay manual-only until the "all clients under that project" wording is
   clarified (proposal)?
