# ADR 0015: Reads from the player's position, Google chunk caching, warm connections, longer read-ahead

- **Status:** Accepted (owner-approved 2026-12-09: "go ahead with 1-4 and approve A and B"). Built in
  Batch 25. Amends ADR 0003 (Google admission), ADR 0006 (defaults), ADR 0008 (Dropbox tail prefetch,
  buffer sharing) and ADR 0011 (eligibility).
- **Date:** 2026-12-09

## Context

The owner reported slow starts and lag while playing videos from H:. A live real-frame VLC run on
2026-12-09 (`vfs/tests/video-bench.mjs`) showed smooth playback once started (119–120 of 120 frames per
30 s for normal-bitrate video), but slow starts: Google 3.3–5.8 s every time (never cached) and Dropbox
up to 12.0 s after a seek. The high-bitrate `final.mp4` (1.93 MiB/s ≈ the whole line) was slightly
choppy on Google (14–17 of 20 frames). Fake-provider timelines (`vlc-seek-check.mjs`, DEBUG perf lines)
found the causes:

1. **Dropbox waited for chunk heads.** The Dropbox buffer block was the whole 4 MiB cache chunk, and a
   chunk is fetched from its first byte. A read 2 MiB into a chunk (a seek, or VLC's 3-byte probe at the
   end of the file) waited for everything before it: 2.0–3.0 s per such read on a ~1.9 MiB/s line.
2. **Reopens of a Dropbox file started empty.** VLC opens a file 5–6 times while starting; Google
   handles share a buffer (ADR 0008), Dropbox handles didn't.
3. **New connections cost ~0.4–0.8 s** (DNS + TCP + TLS) per provider request after a pause
   (`net-baseline.mjs`: 1.0–1.7 s first request vs 0.4–0.7 s on an open connection). The JDK client
   keeps idle HTTP/1.1 connections only 30 s.
4. **Google is never cached**, so every replay and every seek back pays the provider again.
5. **16 MiB read-ahead** is ~8 s of transfer: too little cushion for videos near the line's speed.

The test harness also flattered parallel requests: each fake response got the full 1.9 MiB/s on its own,
while a real home line is shared (Batch 10.5: "parallel connections add nothing"). The fixture gained a
`network.sharedLine` model (one line for all responses) so before/after comparisons are fair.

## Decision

1. **Read from the player's position (aligned buffers).** Buffers of files the cache can hold (Dropbox
   with a pinned `rev`, Google with a `headRevisionId`) use 512 KiB blocks (Dropbox was 4 MiB) and align
   every provider request to the 4 MiB cache chunks:
   - a request never crosses a chunk boundary;
   - a request that starts on a chunk boundary covers the whole chunk (cacheable, Batch 7 rules);
   - a request that starts inside a chunk starts at the reader's block and covers at most 1 MiB past
     the read (or to the chunk's end, whichever is first); read-ahead continues with the rest of that
     chunk, then whole chunks.
   In the cache, a streaming read that starts inside a chunk that is neither cached nor being fetched
   (or whose running fetch is more than 1 MiB short of it) is read from its own offset with the same
   version checks (Dropbox `rev:` pinned and confirmed) and **not admitted** (`partial_chunk`). Only the
   streaming buffer asks for this (`ReadProgress.fromOffset`); Verify read and streaming-off reads keep
   the whole-chunk behaviour.
2. **Dropbox handles share buffers too** (ADR 0008 sharing), keyed additionally by revision; Google keys
   carry the head revision id as well. A different revision never receives another revision's buffer.
3. **Dropbox tail prefetch** fetches the last 2 × 512 KiB blocks (≤ 1 MiB) like Google, instead of the
   whole last 4 MiB chunk. It is not cached when it starts inside its chunk.
4. **Warm connections.** When a file is opened and the provider's content host had no request for 20 s,
   the agent sends 2 requests **without any Authorization header, file id, range or Dropbox argument**
   (Google `GET /drive/v3/files/warm?alt=media`, Dropbox `POST /2/files/download` with no arguments). The
   provider answers 4xx; the small error body is read and discarded so the connection returns to the
   pool. The JDK client's idle keep-alive is raised to 120 s (`jdk.httpclient.keepalive.timeout`, only if
   not already set). No file data is fetched; this is not prefetching.
5. **Google chunk caching (owner-approved rule change).** A Google read of a file with a
   `headRevisionId` is eligible. The chunk is fetched exactly like before (unpinned `alt=media`, exact
   `Content-Range` and total size checks) and answered to the reader at once. It is admitted to the
   encrypted cache only after a `files.get` check that **started after the chunk's last byte arrived**
   reports the same `headRevisionId`, the same size and `canDownload`. Checks are coalesced per file: a
   check that started after a chunk arrived covers that chunk; chunks that arrived during a check wait
   for the next one. At most 8 chunks wait for a check (more are simply not cached). Any failure means
   "not cached", never an error. The cache key includes the head revision id and size, so a new version
   is a new identity; hits are served only to handles whose open-time metadata names that revision.
6. **Longer read-ahead (owner-approved).** Defaults 48 MiB read-ahead, 128 MiB per file, 384 MiB total
   (were 16 / 64 / 256). Saved settings that still equal the old defaults move to the new defaults;
   sizes a user chose are kept.

## Why the Google admission is sound, and its residual risk

The handle's revision `R` comes from metadata read before the fetch (open, or a listing ≤ 30 s old). The
check reports `R` after the chunk arrived. Drive gives every content upload a new revision id, so a
chunk bracketed by "head is `R`" before and after belongs to `R` **unless** a newer revision `R2` of the
**same size** was uploaded and then deleted again (Drive allows deleting the head revision of binary
files, making `R` the head again) while the chunk was being fetched. Only then could bytes of `R2` be
stored under `R`. The window is seconds and needs a same-size upload followed by a revision deletion.
ADR 0003's position that before/after metadata can't make a ranged read atomic still holds in general;
the owner accepted this residual risk for the speed gain. Not verified against Drive: whether deleting
the head revision also restores the earlier `modifiedTime` (if it doesn't, comparing `modifiedTime`
would close this case; not built).

What is unchanged: Dropbox admission; encryption, keys, budget, low-disk, purge on Disconnect and Clear
cache; reads past EOF; `file_changed` handling; Google requests are never revision-pinned (the response
header `X-HyperDrive-Revision-Pinned` stays false for Google).

## Consequences

- Fake provider, shared line, real WinFsp + VLC frames, cold, Big Buck Bunny (`docs/performance.md`,
  Batch 25): Dropbox start 6.4–6.5 s → ~2.3–2.4 s, after a seek 7.9 s → ~1.5–1.8 s; Google start
  3.4–3.6 s → ~2.3–2.4 s, after a seek 2.0–3.1 s → ~1.6–1.9 s. Live numbers: see performance.md.
- Live (2026-12-09, real accounts, real-frame VLC, cold): first picture 1.0–3.1 s from the start and
  1.2–3.9 s after a jump on both providers (main that morning: up to 4.1 s start, 12.0 s jump). Warm
  replays with completion fills: 0.9–1.3 s from the start; warm jumps 1.2–3.2 s.
- Google replays and seeks back into played parts come from the encrypted cache (one small metadata
  request per few chunks while playing; the fixture counts them as `metadataRequests`).
- Seek points inside a chunk are not cached on first play (a replay of exactly that region fetches it
  again); chunks reached from their head are.
- 2 unauthenticated requests per provider per idle period appear in the providers' logs.
- More memory per playing file (up to 128 MiB by default, within the 384 MiB total).
