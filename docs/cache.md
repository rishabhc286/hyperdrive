# Local chunk cache (Batch 7; used by the mounted drive since Batch 9; settings Batch 15)

The local agent keeps an **encrypted, bounded** cache of 4 MiB file chunks on this PC. It is a
performance cache for reads that the agent can prove are bound to one exact file version. It is
**not** an offline-access feature: every read, hit or miss, needs a connected account and a valid
access token for it. (Before Batch 14 it also needed a HyperDrive sign-in; that no longer exists.)

> **Batch 15 summary (model C).** Where the cache lives, the Settings controls, low-disk behaviour
> and "Remove all accounts" are described in [Settings, location and cleanup](#settings-location-and-cleanup-batch-15).
> Some older sections below still say "logout" or "HyperDrive user": read them as "Remove all
> accounts" and "local profile". Manual tests: [cache-checklist.md](cache-checklist.md). Privacy
> wording: [privacy-notes.md](privacy-notes.md).

## Settings, location and cleanup (Batch 15)

Decisions: [ADR 0011](adr/0011-local-cache-model-c.md) (owner, 2026-12-01: 5 GiB default,
256 MiB minimum, 1 TiB maximum, plus Off; keep encryption).

### Where the cache lives

| What | Where | Protection |
| --- | --- | --- |
| Encrypted chunks | **Default `%LOCALAPPDATA%\HyperDrive\cache\v1\…`** (not Roaming, so a roaming profile never copies it), or a `HyperDrive cache` subfolder of a folder the user picks | AES-256-GCM per chunk |
| Cache key | `%APPDATA%\HyperDrive\cache-keys\<hash>.json`: **a different folder from the cache** | Windows DPAPI (Electron `safeStorage`), current Windows user |
| Settings (size, folder) | `%APPDATA%\HyperDrive\cache-settings.json` | Not secret |

The agent gets the folder at launch (`cacheDir` in its bootstrap). Moving the key and the cache
apart means a copy of the cache folder alone (a backup, a disk image of that drive) has no key
next to it; the key is also useless without the same Windows user's DPAPI secrets.

### Settings → File cache

- **Shows:** encrypted bytes used and the limit, the folder, free space on that drive and the
  reserve the cache always leaves free.
- **Size limit:** presets Off, 1, 5 (default), 20, 50 and 100 GB, or a custom size in GB (two
  decimals). A new limit applies **at once**: lowering it evicts least-recently-used chunks
  immediately.
  - Values are **clamped, not refused**: under 256 MiB → 256 MiB, over 1 TiB → 1 TiB, over what the
    drive can hold (the cache's current size plus the drive's free space) → that size, rounded down
    to whole MiB. The screen says which happened.
  - If the drive can't hold even 256 MiB, the change is refused with "not enough free space"; Off
    always works.
- **Off:** budget 0. Nothing is written; every read streams from the provider (Batch 6 path). The
  existing chunks are evicted at once.
- **Clear cache:** usable at any time, after a confirmation (see [Files in use](#files-in-use)).
- **Change folder / Use default folder:** after a confirmation (see [Changing the folder](#changing-the-folder)).

### The limit is never exceeded

- Admission **reserves** a chunk's exact encrypted size before writing it and evicts LRU entries
  until `stored + reserved + this chunk ≤ limit`; otherwise the chunk isn't stored (`cache_full`)
  and the read is still served.
- Chunks being read (**pinned**) are never evicted. The only time usage can be above the limit is
  right after the user **lowers** it while a chunk is being read; that overage is shown and removed
  when the read releases the chunk. Unit test: 72 reads (8 at a time) against a 3-chunk limit; usage
  sampled after every read and the files on disk at the end never exceeded the limit.
- **After a crash or restart** the agent rebuilds its accounting from the files on disk (there is no
  separate index to get out of step): leftover `.tmp` files are deleted, each `.hdc` is counted at
  its real size, recency comes from file times, and the current limit is applied oldest first.
  Unit test: the restarted count equals the sum of the `.hdc` sizes exactly.

### Low disk space

- Before each chunk is written the agent checks the free space of the cache's drive. It always
  leaves **5 % of the drive, at least 2 GiB and at most 10 GiB** free (ADR 0011; the 10 GiB cap is the owner's decision of 2026-12-01;
  estimates, not measured). Examples: 2 GiB on a 40 GiB drive, 5 GiB on 100 GiB, 10 GiB on 1 TB.
- If writing would cut into that reserve, it first evicts LRU chunks; if that isn't enough, the
  chunk is **not stored** (`low_disk`) and the read is served normally from the bytes already
  downloaded. While evicting can still make room the cache simply shrinks below its limit; once even
  an empty cache would cut into the reserve, Settings → File cache and Performance show the
  highlighted status **"Cache paused: low disk space"**. Caching resumes by itself when space returns.
- If the folder's drive can't be reached at all (for example an unplugged drive), the cache is
  bypassed (`cache_folder_unavailable`) and reads stream uncached.
- A read never fails because of the cache.
- **Free space shrinking after the limit was set** (other programs fill the drive): the limit the
  user chose is not rewritten (owner decision 2026-12-01); the cache shrinks oldest-first to keep the
  reserve free, then pauses.
  Choosing a limit again is checked against the free space at that moment. Unit tests: a drive that
  is nearly full from the start, and one that fills up after the limit was set (the reserve is never
  cut into, every read returns exact bytes, caching resumes when space returns).

### Files in use

**Clear cache while files are open:** nothing waits and nothing breaks.
- A chunk that is being read at that moment is deleted right after that read finishes (it is
  "doomed"); new reads no longer see it.
- A chunk still downloading can't be stored afterwards (generation counter): it is served and then
  dropped.
- Open handles keep working and simply miss the cache from then on.
Unit test: a pinned chunk stays readable during Clear and is deleted on release; a fetch in flight
during Clear is served but not stored.

### Changing the folder

**Safest behaviour chosen: clear, don't move** (ADR 0011). The cache is only a performance copy;
moving gigabytes of encrypted files is slow and can fail halfway.
1. The user confirms ("the current cache is deleted, not moved; the drive is unmounted; the local
   agent restarts").
2. The main process opens the folder picker (the renderer never sends a path).
3. The folder is checked: local **fixed NTFS or ReFS** drive (Windows `Win32_LogicalDisk`
   DriveType 3), not the HyperDrive drive, not a network, removable or optical drive, and writable
   (HyperDrive creates its `HyperDrive cache` subfolder and a probe file). Otherwise nothing changes.
4. The drive is unmounted, the choice is saved, and the agent restarts with the new folder, so
   nothing can still be reading the old files.
5. HyperDrive's own files (`v1\<32 hex>\*.hdc|*.tmp`) are deleted from the old folder; anything else
   there is left alone, and folders are removed only when empty.
No file data is lost: everything in the cache also exists at the provider.

### Remove all accounts from this PC (replaces logout)

One confirmed action in Settings, local only:
1. unmount the drive;
2. forget every account: stored (DPAPI-wrapped) refresh tokens deleted, access tokens dropped from
   memory, connection attempts cancelled;
3. drop every credential in the agent (cancels reads in flight);
4. the agent deletes every chunk of the profile and forgets the key; then **every cache key file is
   deleted** (cryptographic erasure of any leftover copy);
5. a **new local profile id** is created;
6. old files from earlier versions are cleaned up (below).
Kept: settings without personal data (drive letter, cache size and folder, streaming). Nothing is
revoked at Google or Dropbox; the confirmation says how to do that.

### Cleanup of files from earlier versions

At every start (and after Remove all), only when they match the old formats exactly:
- `%APPDATA%\HyperDrive\session\refresh-token.json` (the old HyperDrive sign-in): deleted if it is
  exactly `{"v":1,"data":"<base64>"}`.
- `%APPDATA%\HyperDrive\cache-keys\<32 hex>.json` other than the current profile's key, same shape:
  deleted (keys of the old HyperDrive user id).
- The old Roaming cache `%APPDATA%\HyperDrive\agent\cache`: HyperDrive's chunk files swept as above.
Anything else (other names, other content) is left in place. Only counts are logged.

### What the cache never contains (secrets check)

Confirmed by code and by a unit test (`ChunkCacheTest.theCacheFolderHoldsNoTokensKeysIdentifiersOrPlaintext`):
no file name or file content in the cache folder contains the provider access token, the credential
handle, the account id, the profile id, the provider file id, the revision, the cache key (raw,
base64 or hex) or plaintext file content. Tokens live only in `accounts\` (refresh, DPAPI) and in
memory (access); the cache key lives only in `cache-keys\` (DPAPI). The real-DPAPI check
(`vfs/tests/key-protection-check.mjs`) also scans every cache file for plaintext.

Related: [local-agent.md](local-agent.md#bounded-read-contract-batch-6) (the read contract),
[ADR 0002](adr/0002-provider-access-token-delegation.md) (credential delegation) and
[ADR 0003](adr/0003-cache-consistency-and-key-lifecycle.md) (why the cache works this way).

## Eligibility: what may be cached

The read contract distinguishes three things that are easy to confuse:

| Term | Meaning |
| --- | --- |
| **Observed revision** | A revision ID seen in listing metadata (Drive `headRevisionId`, Dropbox `rev`). Knowing it doesn't mean the content request returned that version. |
| **Enforced revision** | A revision the **content request itself** selects, so the provider can't return a different version for it. |
| **Unpinned read** | An ordinary "current content" read. The provider may return whatever version is current. |

Content is cached **only when the read is enforced and confirmed**:

| Provider | Request | Cached? | Bypass reason when not |
| --- | --- | --- | --- |
| Dropbox, expected `rev` known | `files/download` with `path = "rev:<rev>"`. The `Dropbox-API-Result` response header must report the **same** `rev` and size. | **Yes** | `revision_unconfirmed` if the header or its `rev` is missing (the bytes are still served, but not admitted) |
| Dropbox, no expected `rev` | Unpinned `id:` read | No | `version_unknown` |
| Google Drive, `headRevisionId` known (Batch 25) | `files.get?alt=media`: current content only, exact `Content-Range` and total size | **Yes, after a later check**: a `files.get` that started after the chunk arrived must report the same `headRevisionId` and size ([ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md)) | `revision_unconfirmed` if the check disagrees or fails (bytes still served, not stored); `confirm_busy` if 8 chunks already wait |
| Google Drive, no `headRevisionId` | Unpinned read | No | `version_unknown` |

**Dropbox facts (from `files.stone` in the dropbox-api-spec repository, read 2026-11-22):**
- `rev` is "a unique identifier for the current revision of a file".
- `ReadPath` accepts `rev:[0-9a-f]{9,}`, and the download argument says "Please specify revision
  in path instead".
- Treating the bytes of one `rev` as immutable is an **inference** from that wording. It isn't a
  sentence the spec states, which is why the response's own `rev` must also match before
  admission.

**Why Google was never cached before Batch 25** (kept for the record; the owner approved the change in
[ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md), which states the one residual case):
- Drive can't download a specific revision of a file in general: `revisions.get?alt=media` works
  only for revisions marked "Keep Forever".
- `modifiedTime`, size, ETags and before/after metadata checks don't make a ranged read atomic. A
  file can change between the metadata check and the content request, or between two chunks.
- Google reads therefore always use the uncached Batch 6 path and say so in the diagnostic.
- A Google revisions subsystem is deliberately not built in this batch.

**Reads that never touch the cache:** reads at or beyond EOF, and reads of zero-byte files,
return 0 bytes without a provider call (cache outcome `none`).

## Chunks and read amplification

- **Chunk geometry:** chunk size is **4 MiB = 4,194,304 bytes**, aligned to the file start.
  - `chunkIndex = floor(offset / 4194304)`
  - `chunkStart = chunkIndex × 4194304`
  - `chunkEnd = min(chunkStart + 4194304, fileSize)`
  - The last chunk can be short; a zero-byte file has no chunks.
- **Request bound:** the public request bound stays **1 ≤ length ≤ 4 MiB**. A request is clamped
  at EOF and so intersects **at most two** chunks. Both are fetched concurrently and only the
  requested slice is returned.
- **Amplification:** on an eligible miss, the agent fetches **whole chunks**, not just the
  requested bytes. A 100-byte read fetches up to 4 MiB; a 4 MiB unaligned read fetches up to
  8 MiB. Amplification is therefore bounded at 2 chunks per request.
- **Metrics:** `bytesRequested`, `providerBytesFetched` and `bytesServedFromCache` are tracked
  separately so the amplification is visible.
- **Bypassed reads** keep the exact Batch 6 behavior: only the requested range is fetched.

## Cache key and file names

Every value is hashed with **HMAC-SHA-256** under a key derived from the user's cache master key
(see [Encryption](#encryption)).

- **chunk tag** = HMAC over `"chunk"`, format version `1`, the HyperDrive user ID, the connected
  account ID, the provider, the provider file ID, the **enforced** revision, the expected file
  size, the chunk size (4194304) and the chunk index.
- **account tag** = HMAC over `"account"` and the account ID, truncated to 128 bits. It's used to
  purge one account's entries.
- **user tag** = SHA-256 over `"hyperdrive-cache-user-v1"` and the user ID, truncated to 128 bits.
  It names the per-user directory and isn't keyed, so cleanup works even when the key is gone.

**What the key never contains:** access tokens, credential handles, file names, emails or
provider paths. Different users, different account connections and different revisions always
produce different tags, so entries are never shared or merged across them.

**Layout** (under the cache folder: since Batch 15 `%LOCALAPPDATA%\HyperDrive\cache` by default, see above;
before that `%APPDATA%\HyperDrive\agent\cache`):

```
cache\v1\<user tag: 32 hex>\<account tag: 32 hex>-<chunk tag: 64 hex>.hdc
cache\v1\<user tag>\<same name>.<16 random hex>.tmp        (in-progress, encrypted)
```

There is no separate index: each `.hdc` file is self-describing and the file system is the index
(see [Crash recovery](#crash-recovery)). Nothing in the cache directory contains a plaintext file
name, email or provider ID.

## Encryption

- **File format v1:** magic `HDC\x01` (4 bytes), then a 12-byte random nonce, then AES-256-GCM
  ciphertext with a 16-byte tag. That's 32 bytes of overhead per chunk.
- **Associated data:** magic, chunk tag and plaintext length. A file renamed to another chunk's
  name, truncated or edited fails authentication.
- **Nonces:** fresh from `SecureRandom` for every encryption; chunks are never re-encrypted in
  place.
- **Keys:** the per-user master key is 32 random bytes. Two sub-keys come from it with HKDF-Expand
  (RFC 5869, one block: `HMAC-SHA-256(master, info ‖ 0x01)`), one for encryption
  (`hyperdrive-cache-enc-v1`) and one for tags (`hyperdrive-cache-tag-v1`). The extract step is
  skipped because the master key is already uniformly random (RFC 5869 §3.3).
- **Primitives:** JDK `javax.crypto` (`AES/GCM/NoPadding`, `HmacSHA256`). There is no custom
  cryptography.
- **No plaintext on disk:** plaintext is encrypted in memory before the first byte is written, and
  temp files contain ciphertext only. There's no plaintext fallback: if no key is available, the
  disk cache is off and reads go uncached.
- **Authentication failure** (tampering, wrong or old key, corruption): the entry is deleted, the
  corruption counter increases and the chunk is fetched again once. Unauthenticated plaintext is
  never returned.

### Key ownership and lifecycle

- **Owner:** the **desktop main process**. On first need it generates a random 32-byte key per
  HyperDrive user, wraps it with Electron `safeStorage` (Windows DPAPI, the same mechanism as the
  session token) and stores it at `%APPDATA%\HyperDrive\cache-keys\<hash of user id>.json`.
- **Loading:** when the user is signed in, the main process unwraps the key and sends it to the
  agent over the authenticated loopback channel (`POST /local/v1/cache/session`). The agent keeps
  it in memory only. The key never reaches preload, React or logs.
- **If `safeStorage` is unavailable** (or Linux falls back to `basic_text`), no key is created and
  the disk cache is **disabled**. Reads keep working uncached, and Settings says why.
- **If the key file is corrupt or can't be unwrapped**, it's replaced by a new key and the agent is
  told the key is fresh, so it deletes that user's old (now unreadable) entries before use.
- **Logout:** the agent deletes that user's cache files and drops the key from memory; the desktop
  then deletes the wrapped key file.
- **Relogin:** a new key is generated. Nothing from a previous session can be decrypted.
- **Agent restart:** the key is lost from agent memory and resent on the next read or status
  request.
- **Memory hygiene:** Java and JavaScript can't guarantee key zeroization, and HyperDrive doesn't
  claim it.

## Disk accounting and budget

- **Default budget:** **5 GiB = 5,368,709,120 bytes**. Allowed values are `0` (disk cache off) or
  256 MiB–1 TiB. It's set in Settings, validated in the main process and the agent, persisted by
  the desktop (`cache-settings.json`) and sent to the agent at each cache session.
- **What counts against the budget:** encrypted `.hdc` file sizes (ciphertext plus 32 bytes each)
  and the reservations for in-progress temporary files.
- **What doesn't count:**
  - The directory entries themselves and file-system allocation overhead (cluster rounding).
  - Unknown files the agent didn't create. They're ignored and never deleted.
- **Status reports actual encrypted bytes**, never logical plaintext bytes. It isn't labeled
  "space saved".
- **Admission:** before writing a temp file, the agent **reserves** its exact size, evicting
  least-recently-used unpinned entries if needed. If the space still isn't available, the chunk
  is **not admitted** (bypass `cache_full`), and the read is still served from the bytes it already
  fetched. A valid read never fails because the cache is full.
- **Temporary space** is bounded by the fetch pool (4 concurrent chunk fetches, so at most 4 temp
  files of ≤ 4 MiB + 32 B each).

## LRU eviction and concurrency

- **Recency:** an in-memory access-ordered list. A hit moves the entry to the front and updates the
  file's modified time, so recency survives restarts approximately.
- **Eviction:** removes the least-recently-used **unpinned** entries.
  - **Pinned entries** (being read or published) are skipped.
  - **Lowering the budget** evicts immediately. Any overage from pinned entries is reported and
    removed as soon as they're unpinned, so the budget isn't exceeded indefinitely.
- **Fetch deduplication:** concurrent misses for the same chunk share **one** provider fetch.
  - Each waiter has its own cancellation. One waiter giving up doesn't cancel the others; the
    shared fetch is cancelled only when every waiter has gone.
  - Clearing the account's credential (disconnect, logout, re-delegation) cancels the fetch
    itself.
- **Bounds:** reads stay limited to 8 concurrent (4 per account). Chunk fetches are limited to 4
  concurrent, so in-flight chunk memory is bounded (about 16 chunk buffers in the worst case).
- **Locking:** the cache lock is **never held during network or disk-content I/O**. It covers only
  index updates, reservation, and the final rename of a written temp file.
- **Generations:** clear-cache, disconnect, logout and a new session each bump a generation
  counter. A fetch that started under an older generation **can't publish**: its temp file is
  deleted. This prevents late resurrection.
- **No revision mixing:** every chunk of a read is fetched with the same enforced `rev:` and keyed
  by it.

## Crash recovery

- **Publication:** encrypted bytes are written to a `.tmp` file, flushed, then atomically renamed
  to `.hdc`. A crash can leave only a `.tmp` file, never a partial `.hdc`.
- **On start** the agent scans `cache\v1\` (bounded to 200,000 files):
  - It deletes `*.tmp` files.
  - It deletes `.hdc` files with a wrong header, an impossible size or a malformed name.
  - It ignores unknown files and directories.
  - It never follows links or deletes anything outside `cache\v1\`.
- **What the scan can't check:** without the key it can't authenticate content. Corruption found
  later at read time is handled as described under [Encryption](#encryption).
- **Other formats:** a directory for another format version (for example `cache\v2`) is left alone
  and not counted.

## Cleanup policy

| Event | What happens |
| --- | --- |
| **Remove all accounts from this PC** (Batch 15; replaces logout) | Drive unmounted, all accounts and tokens forgotten, all credentials in the agent cleared, the profile's chunks deleted, **all** cache key files deleted, new profile id. See [above](#remove-all-accounts-from-this-pc-replaces-logout). |
| **Change cache folder** (Batch 15) | Drive unmounted, agent restarted on the new folder, HyperDrive's files deleted from the old folder (not moved). |
| **Low disk space** (Batch 15) | LRU chunks evicted to keep the reserve free; otherwise new chunks aren't stored. Reads go on. |
| **Logout / session expiry** (before Batch 14) | Reads are cancelled and delegated credentials cleared (Batch 6). The agent deletes **that user's** cache directory and drops the key, and the desktop deletes the wrapped key file. If the agent can't be reached, it's restarted; the files stay on disk, unreadable without the deleted key, and are deleted at the next cache session start. |
| **Disconnect account** | That account's credential is cleared and its reads cancelled. Its generation is bumped and its encrypted files deleted; other accounts are untouched. The key is **kept** (other accounts use it). If the agent can't confirm, the purge is persisted in `cache-settings.json` and retried at the next cache session, also after an app restart. A delegation or read still in flight is discarded and its credential cleared again. |
| **Clear cache** (Settings, after confirmation) | All of the current user's encrypted files are deleted and the generation is bumped. The key is kept. Reads already being served finish from memory, but nothing they fetched is published. Credentials and remote files are untouched. |
| **App restart** | Nothing is deleted. The wrapped key and the encrypted files persist; the key is handed to the new agent process. |
| **New session for another user** | Leftover directories of other users (only possible after a failed logout cleanup) are deleted. |

**Deletion isn't physical erasure.** The agent deletes encrypted files, but SSD wear levelling,
backups and file-system journals may keep old blocks. Only **logout** also deletes the key; after
Clear cache or Disconnect the key still exists, so any copy of those encrypted files would still be
decryptable by someone who can use that key (software running as the same Windows user). No
cryptographic-erasure claim is made for them.

**The cache isn't an access check.** A hit doesn't contact the provider. The desktop fetches fresh
metadata through the backend before every diagnostic read, which checks the connection, and a hit
still needs a valid delegated credential. But a cache hit does not prove the user still has
permission at Google or Dropbox right now. A file whose sharing was revoked a moment ago can still
be served from a cached chunk until the account is disconnected or the user logs out.

## Metrics

| Metric | Scope | Meaning |
| --- | --- | --- |
| `budgetBytes`, `enabled`, `disabledReason` | Current setting | Configured budget, and why caching is off |
| `encryptedBytesOnDisk`, `entryCount` | Persistent (recomputed by the scan) | Sum of `.hdc` file sizes, number of `.hdc` files |
| `tempBytes`, `overBudgetBytes` | Current | Reserved temp-file bytes; usage above budget held by pinned entries |
| `hits`, `misses` | Agent process lifetime | Chunks served from cache, chunks fetched from the provider for an eligible read |
| `bypasses` (per reason) | Agent process lifetime | Reads not using the cache, by reason |
| `evictions`, `corruptions` | Agent process lifetime | Entries removed for space; entries rejected by authentication or format checks |
| `bytesRequested`, `providerBytesFetched`, `bytesServedFromCache` | Agent process lifetime | Requested slice bytes; bytes received from providers (whole chunks on eligible misses); requested bytes answered from cached chunks |
| `lastCleanup` | Agent process lifetime | Last purge: scope, files removed, files that couldn't be deleted |

Counters reset when the agent restarts. There is no "savings" metric, because there's no measured
baseline to compare against.

## Live evidence so far (Batch 10)

- **Real key protection:** with the real Electron `safeStorage` (DPAPI) and the real agent, a key
  created in one app start was recovered in the next and the encrypted cache answered a read (hit,
  exact SHA-256). Corrupted, truncated or missing key files led to a new key, purge of the user's old
  entries and working reads. No cache file contained plaintext.
- **Dropbox revision proof on ranged downloads: observed live (2026-11-28).** `rev:`-pinned ranged
  downloads were admitted, which the agent does only when the 206 response's `Dropbox-API-Result`
  carries the requested revision and size. Two chunk files appeared for a 5 MiB file (4 MiB + 1 MiB,
  each +32 B AES-GCM overhead); bytes served from them matched the original. The rule is unchanged.
- **Fixed live defect:** mounting didn't hand the cache key to the agent, so mounted Dropbox reads
  were never cached until Verify read or the cache page ran. Mounting now starts the session.
- **Counter fix:** reads that waited for the same chunk fetch each reported the chunk's provider
  bytes; now one read does. The cache's own `providerBytesFetched` was always correct.
- **Measured cost of whole-chunk caching:** a cold random 4 KiB read fetches the whole 4 MiB chunk
  (1024× amplification); sequential reads fetch each chunk once (1.0×).

## The mounted drive (Batch 9)

- Reads through the virtual drive use **this cache unchanged**: same eligibility (Dropbox
  `rev:`-pinned reads confirmed by `Dropbox-API-Result`; Google never), same encryption, budget,
  LRU and per-user/account/version keys. Nothing was loosened for the drive, and the VFS has no
  cache of its own.
- A mounted Dropbox handle is pinned to one revision for its lifetime, so its chunks are cached
  and served under that revision only; a newer revision is a different cache entry.
- `GET /local/v1/vfs/status` counts the drive's own traffic separately: `bytesReturned` (to the
  VFS), `providerBytes` (downloaded for those reads; whole 4 MiB chunks on eligible misses) and
  `cacheBytes` (answered from this cache). The desktop's Virtual drive card shows them.
- **Windows' own cache is separate:** the Windows cache manager keeps recently read file data in
  memory and may answer an application's repeated reads without calling the VFS at all. Neither
  cache's counters therefore equal what an application read. Fixture evidence of agent-cache hits
  used non-cached I/O to force reads to the agent.
- Invalidation is unchanged: disconnect and logout purge as before; late publication after
  invalidation is prevented by the Batch 7 epochs, which mounted reads share.

## Manual verification (requires a real Dropbox app and Google client)

Superseded for Batch 15 by [cache-checklist.md](cache-checklist.md) (Settings, eviction, low disk,
folder change, Remove all). The steps below still apply to cache eligibility; "Sign out" in step 7
is now "Remove all accounts from this PC".

1. **Dropbox miss then hit:** reconnect Dropbox with `files.content.read`. In Files, run **Verify
   file read** on a file larger than 8 MiB at offset 0, length 4,194,304.
   - Expect cache **miss** and provider bytes 4,194,304.
   - Run again: expect **hit**, provider bytes 0, the same SHA-256.
2. **Cross-boundary read:** offset 4,194,000, length 1,000. Expect up to two chunks (a partial hit
   or miss) and the correct digest.
3. **Changed file:** edit the file in Dropbox and refresh the folder. The next read is a miss under
   the new `rev`; the old entries stay until evicted or cleared.
4. **Google (Batch 25):** verify a Drive file twice. Expect a miss (provider bytes = the whole 4 MiB
   chunk), then a hit once the version check has run (a second or so). A file without a head revision
   id bypasses with "version unknown".
5. **Budget:** set the budget to 256 MiB in Settings and read enough distinct chunks to exceed it.
   Encrypted bytes on disk stay ≤ 256 MiB and evictions increase.
6. **Clear cache:** confirm the dialog. Entries go to 0 and the next read is a miss.
7. **Disconnect and logout:** disconnect the Dropbox account and confirm its entries are gone.
   Sign out and confirm `%APPDATA%\HyperDrive\agent\cache\v1\` has no directory for the user, and
   `cache-keys\` no file.
8. **On-disk check:** open any `.hdc` file in a hex viewer. It starts with `HDC\x01` followed by
   random-looking bytes, and no plaintext from the file appears.

## Streaming buffer is separate (Batch 10.5)

The memory-only streaming buffer (ADR 0006) is not part of this cache and changes none of its
rules: Google Drive reads are still never persisted; Dropbox chunks are still admitted only when
`Dropbox-API-Result` proves the requested revision. Read-ahead fetches go through the same
admission path, so read-ahead Dropbox chunks may be stored (encrypted) exactly like chunks read by
an application, and Google read-ahead stays in memory only. Nothing of the buffer touches disk.

Batch 10.6 (ADR 0007): a whole-chunk Dropbox miss may answer the reader from the chunk's validated
prefix while the rest is still downloading. **Admission is unchanged:** the chunk is encrypted and
stored only after it is complete and `Dropbox-API-Result` proved the revision; a chunk whose body
fails after its prefix is never stored. A chunk an application started reading keeps downloading
after its last reader left (≤ 2 at a time, counter `orphanFills`), so a player's reopen finds it in
flight or in the cache; unmount, disconnect and logout cancel such fetches.

Batch 10.7 (ADR 0008): the Dropbox tail prefetch of a recognized video fetches the file's last
4 MiB chunk through the same admission path (stored only with revision proof). Shared Google buffers
are memory only and are not part of this cache.
