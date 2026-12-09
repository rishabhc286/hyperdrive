# ADR 0006: Memory-only read buffer and bounded sequential read-ahead for mounted reads

> **Amended by [ADR 0015](0015-faster-seeks-google-cache-and-warm-connections.md) (Batch 25, owner-approved):** defaults 48 MiB read-ahead / 128 MiB per file / 384 MiB total (were 16 / 64 / 256); buffers of cacheable files use 512 KiB blocks and align requests to 4 MiB chunks (a read inside a chunk is fetched from its position).

Status: accepted (Batch 10.5). Amends ADR 0005 (mounted content reads) and the "no prefetching"
rule. The persistent cache rules of ADR 0003 are unchanged. Amended by ADR 0007 (Batch 10.6): reads
are answered from bytes as they arrive, and read-ahead starts on a read from offset 0 or after one
tight continuation with a 1 MiB window that grows with consumption (section B below is the 10.5 rule). Amended by ADR 0008 (Batch 10.7): Google buffers may be **shared between the open handles of the same file** — short-lived sharing for open handles, **not version-safe caching** (memory only, dropped with the last handle, keyed per generation/account/file/size/modified time and re-checked on every open, 60 s join window, at most 32, cleared on logout/disconnect/unmount/agent restart/credential loss) — and recognized videos get a bounded, once-per-open tail prefetch (setting, rate limited, cancelled on close).

## Context (measured, see [performance.md](../performance.md))

- Every mounted read reached the provider as its own request. Live, a provider request costs
  **~1.0 s before the first byte** on Google Drive and **~0.9 s** on Dropbox (connections were already
  reused; HyperDrive's own overhead was 4–18 ms per read). The line delivered **~1.86 MiB/s**.
- Players and Windows read in small pieces (64 KiB-ish) and jump around (MP4 index, seeks). On
  Google, 8 MiB read as 64 KiB pieces took 157 s (0.05 MiB/s); the same 8 MiB as two 4 MiB requests
  took 8.8 s. On Dropbox, each new 4 MiB piece cost ~3 s with nothing fetched ahead.
- 4 MiB requests already reach the line rate (2.21 MiB/s Google body, 1.86 MiB/s Dropbox), so
  provider requests larger than 4 MiB would not help.

## Decision

The user approved exactly two design-rule changes (and a third that the data did not justify):

### A. Memory-only read buffer per open read handle (`vfs/StreamBuffer`)

- Each agent read handle (`hdf_`) may keep fetched ranges **in memory only**: Java heap byte arrays.
  No temp files, no disk, no memory-mapped files; the persistent encrypted cache (ADR 0003) is a
  separate mechanism with unchanged rules.
- Aligned blocks: **512 KiB for Google Drive** (≈ one round trip of data at ~1 s and ~2 MiB/s, so
  nearby small reads share one request), **4 MiB for Dropbox** (the chunk the encrypted cache fetches
  anyway). Misses are fetched through the handle's existing validated path (credentials, version
  checks, `file_changed`, Batch 7 admission), at most 4 MiB per request.
- Limits (validated, configurable): **per open file 64 MiB** default (8–256 MiB), **all files 256 MiB**
  default (32 MiB–1 GiB), with LRU eviction of blocks nobody is reading. Over a limit, a read is
  served unbuffered (never failed for lack of memory).
- Dropped (and best-effort zeroed) on handle close, unmount, logout, disconnect, agent restart, mount
  generation change and settings change. **Java cannot guarantee zeroization**: copies may exist in
  the heap until garbage collection, and the OS may page heap memory to the page file. The buffer is
  not presented as secure memory.
- A buffer belongs to one handle and therefore one version context (Dropbox revision pinned at
  open; Google size checked on every request). A detected change (`file_changed`) drops the buffer and
  fails every later read of that handle: buffered bytes are never served across versions.

### B. Bounded sequential read-ahead

- Triggered only after a **sequential pattern**: two reads in a row that start within 256 KiB before
  / 2 MiB after where the previous read ended (tolerating the overlaps and gaps of Windows' cache
  manager). Random access never triggers it; a seek away cancels read-ahead outside the new window.
- **Window 16 MiB** default (0–64 MiB, at most half the per-file limit; 0 = buffer only). Never past
  EOF; never a full-file download.
- Concurrency: at most **2** read-ahead requests per open file, **3** per account (the read engine
  allows 4), **4** overall. Cancelled read-ahead that hasn't started makes no provider request.
- Back-off: a read-ahead request answered with a rate limit (429, Google 403 rate reasons) pauses
  read-ahead for that account for **max(30 s, Retry-After)**; server errors/timeouts **15 s**; "agent
  busy" 1 s. Foreground reads are not delayed by the back-off; the provider reader's own bounded
  retries (≤ 2 s Retry-After) are unchanged. Read-ahead never retries itself.

### C. Provider requests larger than 4 MiB — not implemented

Approved, but the measurements show 4 MiB requests already reach the line rate; larger requests
would only increase waste on seeks. The agent→provider and agent→VFS limits both stay 4 MiB.

### Off switch

`enabled = false` restores exactly the Batch 9/10 path (no buffer, no read-ahead). Settings come
from the desktop (Settings → Streaming) through the admin route `POST /local/v1/vfs/streaming`.

## Still forbidden

- Plaintext on disk (other than the unchanged, encrypted, revision-proven Dropbox cache).
- Google persistent caching; serving buffered bytes across versions; loosening Dropbox admission.
- Full-file speculative downloads, read-ahead for random access, read-ahead past EOF, retry storms.
- Any change to what the VFS, Electron or React receive (no tokens, keys or file bytes).

## Consequences

- Fewer provider requests and overlapped waits for sequential reading; small nearby Google reads
  share a 512 KiB fetch (up to 512 KiB of amplification per cold random read on Google).
- More memory: up to the configured total, typically 16–64 MiB per streaming file.
- **Bandwidth still caps playback:** a video whose bitrate exceeds the line rate cannot play smoothly
  on first play however it is buffered. Provider quotas can also cap throughput.
- Google consistency is unchanged in kind: a same-size remote change during an open read is still
  not detected; the buffer can extend how long older bytes of an open file are served.
