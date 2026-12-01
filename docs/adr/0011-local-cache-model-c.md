# ADR 0011: Local cache settings and lifecycle under model C

- **Status:** **proposed** (Batch 13, 2026-12-01). Design only. Owner answers (2026-12-01): keep
  the size values 5 GiB / 256 MiB / 1 TiB plus Off, and keep the cache encrypted.
- **Builds on:** [ADR 0003](0003-cache-consistency-and-key-lifecycle.md) and [cache.md](../cache.md).
  Cache eligibility does not change: Google reads stay uncached, and Dropbox chunks are cached
  only for `rev:`-pinned reads confirmed by `Dropbox-API-Result`.
- **Evidence of today's behaviour:** [batch-13-findings.md](../batch-13-findings.md#3-cache-limit-and-clear-cache).

## What exists today (verified by reading the code)

- **Size limit:**
  - default 5 GiB;
  - allowed values are 0 (off) or 256 MiB–1 TiB;
  - checked in the agent, the desktop main process and the renderer;
  - the setting persists in `cache-settings.json`.
- **Usage:** encrypted bytes on disk, entry count, hits/misses and evictions are shown in
  Settings → Cache.
- **Clear cache:** a button with confirmation; it deletes all of the current user's chunk files
  and keeps the key.
- **Eviction:** least-recently-used entries go first. Pinned entries (being read or written) are
  never evicted; any overage they cause is removed as soon as they are released.
- **Encryption:** AES-256-GCM per chunk, with a per-user key wrapped by DPAPI (`safeStorage`).
- **Logout:** deletes the user's chunk files and the key.

**Missing today:**
- choosing a cache folder;
- low-disk protection: the agent never checks free disk space;
- uninstall cleanup (there is no installer yet);
- the cache lives under `%APPDATA%` (**Roaming**). On a PC with a roaming profile, Windows may
  copy the cache to a server.

## Decision (proposed)

### Settings (Settings → Cache)

| Setting | Proposal | Owner |
| --- | --- | --- |
| Size limit | **Default 5 GiB, minimum 256 MiB, maximum 1 TiB, or Off** (= today's values; no code change) | **Decided 2026-12-01**: keep these values |
| Usage | Show the encrypted bytes used, the limit and free space on the cache drive | — |
| Folder | Default `%LOCALAPPDATA%\HyperDrive\cache` (**moved from Roaming**). User may pick another folder: local fixed NTFS drive only, never the HyperDrive drive itself, never a network or removable drive | — |
| Clear cache | Keep today's button and confirmation | — |

**Changing the folder:** the old cache is **cleared, not moved**; the new folder starts empty.
Moving gigabytes of encrypted chunks is slow and error-prone. The app shows what will happen
before it acts. If the folder is unreachable at start (for example an unplugged drive), the disk
cache is off with a clear reason, and reads still work uncached.

**Migration from today's location:** on first start of the model C build, the old Roaming cache
is deleted. Its key belongs to a HyperDrive user id that no longer exists, so it can't be read.
Nothing is copied.

### Eviction (unchanged)

- Least-recently-used, unpinned entries first.
- Lowering the limit evicts at once; pinned entries are removed when released.

### Files in use

- A chunk being read is pinned and never deleted underneath a reader. This is today's
  behaviour.
- Clear cache while files are open:
  - reads already in progress finish from memory;
  - nothing fetched before the clear can be written back (generation counter, today's
    behaviour);
  - open handles keep working and simply miss the cache.

### Low disk space (new)

- **Before writing a chunk**, the agent checks free space on the cache volume
  (`FileStore.getUsableSpace`). If writing would leave less than **max(2 GiB, 5 % of the
  volume)**, it first evicts LRU entries. If that's still not enough, the chunk is **not cached**
  (new bypass reason `low_disk`). The read is still served.
- The reserve values are a proposal (estimate, not measured).
- The check runs once per chunk admission. It is cheap compared with a 4 MiB network fetch, but
  this is not measured yet.
- Settings shows "Cache paused: low disk space" while it happens.
- A read never fails because of the cache. This rule stays.

### Clearing

| Event | Result |
| --- | --- |
| Disconnect an account | That account's chunks deleted (today's behaviour) |
| Remove all accounts from this PC (replaces logout, ADR 0010) | All chunks deleted **and the key deleted**, so leftover copies (SSD, backups) can't be decrypted |
| Clear cache | All chunks deleted; key kept |
| Uninstall | Cache folder and key deleted (the installer's "remove local data" choice). The proposal is to always delete the cache and key, even if the user keeps settings. The cache is worthless without tokens, and deleting the key is the cryptographic erasure. |

### Encrypt at rest or not

**Decision (owner, 2026-12-01): keep encryption.**
- It already exists, is tested (including real DPAPI in `key-protection-check`) and costs about
  32 bytes per 4 MiB chunk.
- It protects cached file contents from other Windows users, from disk images and backups, and
  after "Remove all accounts" or uninstall (key deletion = erasure).
- It does **not** protect against software running as the same user. That software could also
  read the files through the drive.

The alternative, an unencrypted cache documented as such, would remove the key handling but give
up all of the above. That isn't worth it, because the code exists.

### What the cache never contains

**Confirmed from code and docs:**
- chunk files hold only AES-GCM ciphertext of file bytes, under a name built from HMAC tags;
- the tag inputs are user id, account id, provider, file id, revision, size, chunk size and
  index (`CacheCrypto.chunkTag`, `agent/.../read/CacheCrypto.java:65-67`);
- no tokens, credential handles, file names, emails or paths are in the cache.

The cache **key** is a separate DPAPI-wrapped file (`cache-keys\`), not a token. Under model C
the provider refresh tokens live in `accounts\` (ADR 0010), never in the cache folder.

### Key identity under model C

There is no HyperDrive user id any more. Proposal:
- a random **local profile id** (UUID, created once per Windows user, stored in
  `%APPDATA%\HyperDrive\profile.json`) takes its place in the cache key and tags;
- "Remove all accounts" creates a new profile id and key.
