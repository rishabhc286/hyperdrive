# ADR 0007: Faster open and first bytes for mounted reads

Status: accepted (Batch 10.6). Amends ADR 0005 (where OpenRead's metadata comes from) and ADR 0006
(when read-ahead starts and how large it is). The persistent cache rules of ADR 0003, the 4 MiB
request bound and every version check stay as they were. No new kind of prefetching: tail prefetch
for index-at-end videos was **not** implemented (it needs the user's explicit approval).

## Context (Batch 10.5 live measurements, [performance.md](../performance.md))

After Batch 10.5, a cold Dropbox video still needed 3.3–5.9 s to its first frame (7.2–7.9 s after a
seek), Google 11.5–16.8 s (14.7–20.1 s). The time went to:

1. **Open:** ~1.7–1.9 s per open, mostly the backend lookup of the file's metadata, and VLC opens a
   file 2–3 times.
2. **Dropbox first bytes:** a cold read waited for the whole 4 MiB chunk (~0.9 s to the first byte
   + ~2.2 s body) although it needed only the first few KiB.
3. **Google read-ahead started late:** only after two sequential reads, then with the full window;
   the first reads after open/seek were chains of single 512 KiB requests (~1.3 s each).

## Decision

### 1. Reuse recent metadata at open (`vfs/RecentMetadata`)

- The backend's listing entries now also carry `providerRevision` and `canDownload`: the same
  owner-checked values the single-file route returns (no names, hashes or paths added).
- The agent keeps complete file entries from **this mount's own listings** (and from earlier opens)
  in memory for **30 s**, the lifetime of the VFS's own directory snapshot (so the size Windows
  expects at open is from a listing at most that old anyway). Keyed by mount generation, account and
  provider file id; at most 20,000 entries.
- Only complete entries are kept: kind FILE, downloadable, known size, a known provider for the
  account (from this generation's accounts listing), and for Dropbox a revision. Anything else, or an
  older backend without the fields, falls back to the backend lookup exactly as before.
- Every OpenRead check is unchanged and applies to reused metadata alike (id match, kind, size equal
  to what Windows shows, Dropbox revision format). Dropped on unmount, new mount, logout (via
  unmount), disconnect of the account, and for one file when its size mismatches at open or a read
  reports `file_changed` or `not_found`.
- **Semantics:** an open within 30 s of a listing may pin the revision the listing saw, even if the
  file changed in between. That is the same version Windows is still showing; Dropbox serves that
  exact revision (`rev:` + `Dropbox-API-Result` proof) or fails; Google still checks the size on
  every request. Never bytes of a version other than the one the handle is bound to.

### 2. Early answers from bytes as they arrive (`read/ReadProgress`)

- The provider reader reports validated bytes while a response body is still arriving, **only after
  the headers passed every check** (status, exact `Content-Range`, expected total size, Dropbox
  `Dropbox-API-Result` revision and size). Reported bytes are final: a later failure of the same
  response fails the fetch and drops it; it never changes bytes already answered.
- The chunk cache forwards this for a read of exactly one whole chunk that misses (the 4 MiB Dropbox
  stream block). **Admission is unchanged:** a chunk is stored only after the complete chunk with its
  revision proof; a chunk failing after its prefix is never stored.
- The stream buffer fetches every block on a pool thread; a read whose bytes have arrived is answered
  at once while the rest keeps downloading. Towards the VFS a read is still all-or-nothing: the
  complete requested range, or a failure. Each fetch has its own cancel token: the application read's
  deadline/close cancels it only while that read still waits; close, unmount, disconnect and remote
  changes cancel it through the buffer as before.
- A foreground fetch refused as `too_busy` (other handles' read-ahead holding the account's slots)
  is retried every 25 ms for at most 2 s instead of failing the application's read.
- **A started chunk finishes into the cache.** Players close and reopen a file several times while
  starting (VLC: 5 opens before the first frame after a seek). With early answers, closing the handle
  used to cancel the 4 MiB chunk it had started, so every reopen paid a new provider wait (measured:
  seek 9.7 s → 10.4 s, fake provider). Now a shared chunk fetch that is already delivering validated
  bytes, and that an application (not read-ahead) was reading, keeps running when its last reader
  leaves: at most **2** such fetches at a time, no read slot held, and the next reader of that chunk
  **joins** it (its bytes at once, no new request). Admission rules unchanged. Unmount, new mount,
  disconnect and logout cancel them (disconnect/logout also through the credential, as before).
  A first attempt that kept each closed handle's read open held the account's read slots and failed
  VLC with `too_busy` (fake provider); it was replaced by this design before any live use.

### 3. Read-ahead that starts early and grows

- Starts when a run begins at **offset 0** (a file read from its beginning), after **one tight
  continuation** (a read starting at most 256 KiB past where the last ended), or under the 10.5 rule
  (two continuations within the 256 KiB-back / 2 MiB-forward tolerance).
- Window = **1 MiB + 2 × the new bytes the run has read**, capped by the setting (16 MiB default).
  A seek away restarts the run (small window again) and cancels read-ahead outside it.
- While the window is small it is split into two requests that run in parallel; a grown window uses
  4 MiB requests. Limits unchanged: 2 per open file, 3 per account, 4 overall; back-off unchanged;
  never past EOF.
- Read-ahead **waits while the block being read has more than 2 MiB left to arrive** (about one
  provider wait at the measured line rate): on a shared line a second 4 MiB request would halve the
  speed of the one the application is waiting for. Google's 512 KiB blocks never wait.
- An isolated read elsewhere (not at 0, no continuation) fetches nothing ahead. A short run around a
  scattered read now fetches at most ~1.3 MiB ahead instead of the full 16 MiB window.

## Still forbidden

Everything listed in ADR 0006, plus: reusing metadata across mount generations, users or accounts;
serving bytes before the response headers are validated; admitting a chunk before it is complete;
tail or whole-file prefetch.

## Consequences

- One backend request fewer per open of a just-listed file; VLC's repeated opens share one lookup.
- Dropbox first bytes after ~1 s (first byte of the 4 MiB response) instead of ~3 s; the chunk still
  completes and is still cached.
- Google starts parallel read-ahead with the first read of a file or a seek target.
- Extra cost: a file read from offset 0 (Explorer thumbnails, Defender scans) fetches up to 1 MiB
  ahead (Google: two 512 KiB blocks; Dropbox: usually nothing, the first 4 MiB block covers it).
- More threads hold fetches briefly after a read was answered (bounded by the same concurrency limits);
  up to 2 Dropbox chunk fetches (≤ 8 MiB) may finish after the handles that started them closed.
- **Not solved: Google reopens.** Each new handle has its own empty memory buffer and Google has no
  persistent cache, so each of VLC's probing reopens costs one provider wait (~1 s; about 5 s of the
  Google first frame in the fake-provider run). Sharing memory buffers between handles of the same
  file would change ADR 0006's "one buffer per handle" rule and needs the user's approval.
- Bandwidth and the ~1 s provider wait per cold request still bound first play; 1–2 s for a cold
  first frame is not reachable on the measured line (see performance.md).
