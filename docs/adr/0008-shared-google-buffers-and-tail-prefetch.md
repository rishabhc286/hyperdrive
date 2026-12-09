# ADR 0008: Shared Google buffers for open handles, and video tail prefetch

> **Amended by [ADR 0015](0015-faster-seeks-google-cache-and-warm-connections.md) (Batch 25):** Dropbox handles share buffers too (the key now includes the revision for both providers); the Dropbox tail prefetch is the last 1 MiB (was the whole last 4 MiB chunk).

Status: accepted (Batch 10.7), both approved by the user with conditions (2026-11-29). Amends
ADR 0006 (one buffer per handle; no prefetching beyond sequential read-ahead). ADR 0003 cache rules,
ADR 0007 behavior and every version check are unchanged.

## Context (fake provider, 1 s per request, 1.9 MiB/s; see performance.md "Batch 10.7")

After Batch 10.6, ~5 of Google's ~8 s to VLC's first frame were VLC's probing reopens: VLC opens a
file 5–6 times while starting, and **22 of 24 opens happened while another handle of the same file
was still open** (measured, `perf mounted-open-handles sameFileOpen=`). Each new handle had an empty
buffer and Google has no persistent cache, so each reopen paid a ~1 s provider wait. Index-at-end
MP4s also paid one more cold wait when VLC jumped to the index.

## Decision 1: short-lived sharing of Google buffers between open handles (`vfs/SharedStreams`)

This is **short-lived sharing for open handles, not version-safe caching.** Google reads still
cannot be pinned to a version, and nothing here makes them so.

- Memory only (the ADR 0006 buffer). A shared buffer is **dropped when the last open handle of that
  file closes**. When no handle reads from it any more but another handle of the same file is still
  open, it waits idle at most until its 60 s join window ends (a sweep closes it then). Reason
  (measured): VLC's probe handles mostly open and close in turn while one long-lived handle of the
  file stays open (very likely Windows' own file object); a first version that dropped the buffer
  with the last *reading* handle only helped when that long-lived handle happened to hold the buffer
  (fake provider, streaming switched off then on: 6.1 s / 8.7 s instead of 2.8 s / 2.5 s).
- Keyed by mount generation (so user and grant), account, provider file id, **size and modified
  time**. Without a modified time nothing is shared. **Every open re-checks** size and modified time
  against its own metadata; on a mismatch the old buffer is never handed to the new handle (it stays
  only with the handles already using it) and the new handle gets a fresh buffer. The open's
  metadata may be up to 30 s old (ADR 0007 reuse, the same window as the VFS's own listing).
- **Short expiry:** a buffer older than 60 s is not joined by new opens.
- **Hard caps:** at most 32 shared buffers (more open files get private buffers); each shared buffer
  stays within the per-file (64 MiB) and total (256 MiB) byte limits, counted once.
- **Cleared** on logout, disconnect, unmount, new mount, agent restart and credential loss
  (credentials cleared, or a renewal reported as failed).
- Each handle keeps its own sequential state (cursor): one handle's seek never cancels another's
  read-ahead; a closing handle cancels the read-ahead it started.
- Dropbox is not shared: its reopens already hit the encrypted, revision-proven cache (ADR 0003/0007).

## Decision 2: tail prefetch for recognized videos

- **Recognized types only:** MP4 family (`.mp4`, `.m4v`, `.mov`), where the index is often at the
  end. The type comes from the extension in this mount's own listing (the name is not stored or
  logged); an open without a recent listing gets no tail prefetch.
- **Known size ≥ 8 MiB; once per open; small fixed cap:** Google the last 2 × 512 KiB blocks
  (≤ 1 MiB), Dropbox the last 4 MiB cache chunk (admitted to the encrypted cache under the unchanged
  rules, so reopens read it from there).
- **Rate limited:** at most once per file per 60 s and 6 per account per minute; inside the existing
  read-ahead limits (2 per file, 3 per account, 4 overall) and back-off.
- **Cancelled on close** (of the handle that started it, also on a shared buffer), unless an
  application already read from it: such a Dropbox chunk finishes into the encrypted cache like any
  chunk an application started (ADR 0007), so a player's reopen finds it. Found live: without this,
  a quick header read that took its index from the tail block and closed cancelled the chunk, and the
  per-file rate limit then made VLC fetch the end cold (Dropbox index-at-end 0.9 → 3.0 s).
- **Counted:** `tailPrefetchRequests`, `tailPrefetchBytes`, `tailPrefetchBytesWasted`,
  `tailPrefetchRateLimited`; provider bytes are counted at the source (`provider.bodyBytes`), and
  read-ahead/tail bytes now also count in the drive's `providerBytes`/`cacheBytes`.
- **Setting:** Settings → Streaming → "Fetch the end of a video when it's opened" (`tailPrefetch`,
  default on; off = never). Settings saved before 10.7 keep their values with it on.
- No general prefetching: nothing else is fetched without a read.

## Measured before/after (fake provider, real agent + VFS + WinFsp + VLC, 2 runs each)

| VLC first frame | 10.6 | + sharing | + tail prefetch |
| --- | --- | --- | --- |
| Google, index at start: start / seek | 8.2–8.3 s / 9.7 s | 2.9 s / 2.5 s | **2.0 s / 2.5–2.6 s** |
| Google, index at end: start / seek | 11.6 s / 12.1 s | 4.1 s / 1.5 s | **2.0–2.1 s / 1.5 s** |
| Dropbox, index at start: start / seek | 4.7–4.8 s / 6.4 s | 4.9 s / 6.4 s | **3.6–3.7 s / 6.4 s** |
| Dropbox, index at end: start / seek | 5.0 s / 6.2–6.3 s | 4.9 s / 6.2 s | **3.8–4.5 s / 6.2–6.3 s** |

Provider bytes per VLC run: Google 4.4–5.0 MiB → 1.5–2.7 → **0.75–1.67 MiB** (amplification
5.6–9.9× → 1.0–3.3×); Dropbox unchanged (7.67 / 11.67 MiB: VLC reads the end anyway). Peak buffer
memory: Google 3.7–4.2 → 2.7–3.2 MiB; Dropbox 13–21 → 17.5–25.5 MiB (the tail chunk; within the caps).
Peak agent working set unchanged (~130–320 MiB). Live numbers: performance.md.

## Consequences

- Google's start is no longer dominated by reopens; one cold provider wait (~1 s) plus transfer
  remains, and the line rate still caps first play.
- On index-at-start files the tail prefetch is unnecessary (bounded: 1 MiB Google, one 4 MiB
  Dropbox chunk, once per file per minute); it is counted as wasted if unread.
- A Google file changed at the provider while handles share a buffer is treated as before for those
  handles (size checked per request; same-size changes not detected, ADR 0006); new opens with a
  different size or modified time never join it.
