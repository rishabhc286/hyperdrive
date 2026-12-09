# Streaming performance (Batch 10.5)

Measured, not estimated. Every number below says whether it is **live** (real Google Drive / Dropbox
test accounts through the real app, agent, VFS and WinFsp mount on the development PC) or **fake**
(the TEST-ONLY fixture provider with injected latency/bandwidth). Fake numbers are never presented
as live ones. Design changes: [ADR 0006](adr/0006-memory-buffer-and-read-ahead.md).

## Environment

- Windows 11 x64 development PC on Ethernet; WinFsp 2.1; JDK 25 (agent targets 21); Electron 45.
- Accounts: a Google Drive test account and a Dropbox development-app account (2026-11-28).
- Test files (non-sensitive): `HD-Stream/hd-64mib.bin` (64 MiB generated), `bbb-index-at-start.m4v`
  and `bbb-index-at-end.m4v` (Big Buck Bunny 640×360, © Blender Foundation, CC BY 3.0, 121 MB, 596 s,
  0.19 MiB/s; the second is the same file with the MP4 index moved to the end by
  `vfs/tests/lib/mp4-move-index.mjs`, no re-encoding), and `final.mp4` (the user's own 25.8 MB, 13 s
  test video, 1.93 MiB/s, index position measured below). Only timings, sizes and hashes recorded.
- "Before" = the frozen Batch 10 agent (unchanged read path, plus DEBUG timing lines only).
  "After" = Batch 10.5 with default streaming settings. Each live run starts with an empty Dropbox
  cache (Settings → Clear cache) and a fresh mount (no Windows cache of the volume).

## Method and tools

| Tool | Measures |
| --- | --- |
| `vfs/tests/net-baseline.mjs` | The line itself, without HyperDrive: DNS/TCP/TLS/server time to the provider API hosts (unauthenticated requests), connection reuse, download bandwidth and 1/2/4/8 parallel downloads (public speed-test endpoint) |
| Agent DEBUG `perf` lines | Per provider request: time to response headers (connect + TLS + provider processing), body transfer, bytes, HTTP version; per mounted read: total time, provider/cache/buffer bytes. No ids, names or tokens |
| `vfs/tests/perf-log-summary.mjs` | Summarizes those lines for a time window |
| `vfs/tests/unbuffered-bench.ps1` + `stream-bench.mjs` | Exact-size non-cached reads through the drive: first byte, scattered small reads, sequential 64 KiB vs 4 MiB, 1/2/4/8 parallel 4 MiB reads; agent TCP connections to :443 |
| `vfs/tests/video-bench.mjs` | Real VLC playback (no output devices, software decoding): time to the first frame proven by a written PNG (scene filter), then frames and longest gap over 30 s; from the start and after a seek to the middle. Paced playback simulation (reads in order at the video's own bitrate, 2 s buffer target) counting stalls |
| `vfs/tests/vlc-seek-check.mjs`, `vfs/tests/replay-check.mjs` | Fake provider: real-frame VLC off vs on; replay of a recorded read sequence with byte comparison |
| `vfs/tests/stream-fixture-bench.mjs` | Fake provider with live-like latency/bandwidth: streaming off vs on, byte-exactness, request counts, 429 + Retry-After back-off |

Run order for a comparable live run: Settings → Clear cache → Unmount → Mount → bench.

## Before: measured live (frozen Batch 10 agent, cold cache), 2026-11-28

### The line, without HyperDrive (`net-baseline.mjs`)

| Measurement | Result |
| --- | --- |
| Download, 1 connection (public speed test) | 1.77 MiB/s |
| Download, 4 / 8 parallel connections | 1.82 / 1.85 MiB/s aggregate (parallelism adds nothing) |
| Google media host, fresh connection | DNS 5 ms, TCP ~50 ms, TLS ~55–95 ms, **server ~620–650 ms** |
| Google, 5 requests on one connection | 624–778 ms each (reuse saves only the handshake) |
| Dropbox content host, fresh connection | TCP ~100–125 ms, TLS ~110–165 ms, server 435–1096 ms |

### Inside the agent (DEBUG `perf` lines, `perf-log-summary.mjs`)

| Provider | Requests | Time to headers (median) | Body | Notes |
| --- | --- | --- | --- | --- |
| Google Drive, 64 KiB–1 MiB | 129 | **1021 ms** (p90 1128) | 145 ms | 0.43 MiB/s: waiting dominates |
| Google Drive, 4 MiB | 17 | 762 ms | 1810 ms, **2.21 MiB/s** | line rate |
| Dropbox, 4 MiB (cache chunks) | 25 | **921 ms** (p90 1309) | 2153 ms, **1.86 MiB/s** | line rate |

One TCP connection to :443 was reused for all requests; HTTP/1.1. Agent + loopback + WinFsp overhead:
4–18 ms per read (median mounted read served from memory/cache: 4 ms).

### Through the drive (`stream-bench.mjs`, exact non-cached reads)

| Workload | Google Drive | Dropbox |
| --- | --- | --- |
| Open + first 64 KiB | 5.6 s | 2.9 s |
| 8 scattered 4 KiB reads, median each | 1.39 s | 3.13 s (each fetches a 4 MiB chunk) |
| 8 MiB sequential as 64 KiB reads | **157 s (0.05 MiB/s)**, 128 provider requests | 6.1 s (1.31 MiB/s) |
| 8 MiB sequential as 2 × 4 MiB reads | 8.8 s (0.91 MiB/s) | 3.7 s (2.17 MiB/s) |
| 1 / 2 / 4 / 8 parallel 4 MiB reads | 0.84 / 1.22 / 1.30 / 1.04 MiB/s | 1.06 / 1.10 / 1.02 / 0.92 MiB/s |

### Video: see "Playback" below

The first video runs timed VLC's log line "Received first picture". That line proved unreliable
headless (missing on runs that were demonstrably decoding, even with zero network delay), so those
numbers are discarded. All video numbers below use real-frame proof (VLC's scene filter writing
decoded frames as PNG files, software decoding) and were measured live in two rounds on 2026-11-28
with the same agent: **streaming off** (= the Batch 10 read path) vs **streaming on**, each with a
cleared cache and a fresh mount.

## Root causes (from the data above)

1. **Google Drive: per-request waiting times many small requests.** Every mounted read was one
   provider request costing ~1 s before any data (Google's server time ~0.65 s even unauthenticated,
   plus TLS/auth). Windows and players read 64 KiB at a time, so throughput collapsed to ~0.05 MiB/s
   though the line carries ~1.9 MiB/s. Not the agent (4–18 ms) and not connection setup (reused).
2. **Dropbox: no overlap.** Reads are 4 MiB chunk fetches at line rate, but each new chunk waits
   ~0.9 s + ~2.2 s with nothing fetched in advance, so a player stalls at every chunk boundary.
3. **The line itself:** ~1.8–1.9 MiB/s; parallel connections add nothing. A video above that bitrate
   (`final.mp4`, 1.93 MiB/s) cannot play smoothly on first play no matter how it is buffered.
4. **Not causes:** 4 MiB request cap (4 MiB already reaches line rate), agent CPU/locking, HTTP/1.1
   vs HTTP/2 (one reused connection; the wait is server-side).

## Changes (ADR 0006)

Memory-only per-handle buffer with 512 KiB (Google) / 4 MiB (Dropbox) blocks, bounded sequential
read-ahead (16 MiB window, ≤ 2 in flight per file), back-off on rate limits; provider requests stay
≤ 4 MiB. Settings → Streaming (on by default; off = exact Batch 10 path).

## Fake provider comparison (NOT live; `stream-fixture-bench.mjs`)

Fixture provider with 1000 ms latency and 1.9 MiB/s (modelled on the live numbers), real agent,
VFS and WinFsp mount, 24 MiB read sequentially in 64 KiB pieces, SHA-256 checked:

| | Streaming off | Streaming on |
| --- | --- | --- |
| Google-like | 0.06 MiB/s, 384 requests | **2.18 MiB/s**, 9 requests, 24.5 MiB fetched |
| Dropbox-like | 0.82 MiB/s, 6 requests | **1.87 MiB/s**, 9 requests, 28.0 MiB fetched |
| Scattered 4 KiB reads (median) | Google 1006 ms / Dropbox 3108 ms | 1264 ms / 3110 ms (no read-ahead for random access) |

Also: in-flight provider requests ≤ 3; buffer memory 0 after unmount and revoke; 429 with
Retry-After 1 s absorbed (exact, 9 requests for 16 MiB); 429 with Retry-After 60 s: read-ahead
backed off, 8 requests, the foreground read failed as it did before this batch.

## After: measured live (Batch 10.5 agent, defaults, cold cache), 2026-11-28

### Through the drive (`stream-bench.mjs`)

| Workload | Google Drive before → after | Dropbox before → after |
| --- | --- | --- |
| 8 MiB sequential as 64 KiB reads | **157 s → 6.5 s** (0.05 → 1.23 MiB/s; 128 → 3 provider requests) | 6.1 s → 6.6 s (1.31 → 1.21 MiB/s) |
| 8 MiB as 2 × 4 MiB reads | 8.8 s → 8.9 s | 3.7 s → 4.0 s |
| 8 scattered 4 KiB reads, median each | 1.39 s → 1.50 s | 3.13 s → 3.95 s |
| Open + first 64 KiB | 5.6 s → 13.9 s* | 2.9 s → 10.2 s* |

\* The after run started right after the video runs; the first open waited behind that file's
in-flight read-ahead (provider requests per account are limited). Not re-measured in isolation.

Dropbox scattered reads: with Windows' own read-ahead around each 4 KiB read, the agent saw short
sequential runs and fetched ahead: **43.5 MiB fetched for 32 KiB requested** (18 requests). Random
access within such patterns can trigger read-ahead; it is bounded (window, concurrency) but wasteful.
Listed as a limitation.

### Integrity with read-ahead on (`live-drive-check.mjs`)

All HD-Test files read through the drive match their SHA-256 on both providers; offsets, final partial
read, EOF and the 4 MiB chunk boundary are exact; writes are rejected; no plaintext in any cache
file; Dropbox chunks still admitted only with `Dropbox-API-Result` proving the revision; Google added
no cache files (67 → 67). Apps: WIC PNG decode, Explorer zip, Edge PDF, VLC MP4/WAV at offsets: pass
on both. Only failures: Dropbox `hd-empty.bin` not uploaded (test data, known).

## Playback (live, real-frame VLC + paced reader), streaming off → on

VLC with no audio/video devices and software decoding; first frame = first PNG written; "then" =
frames written during the next 30 s (5 s for the 13 s clip); every 6th frame is written, so 120 in
30 s = full speed (24 fps).

| Google Drive | Off | On |
| --- | --- | --- |
| Big Buck Bunny (index at start), first frame | 82.6 s | **11.5 s** |
| … after a seek to the middle | 74.7 s | **14.7 s** |
| … playback after the first frame | 71 frames / 30 s (≈ 60 % speed) | **118–120** (full speed, max gap 0.4 s) |
| Big Buck Bunny (index at end), first frame / after seek | 75.6 s / 74.5 s | **12.2 s / 14.7 s** |
| `final.mp4` (1.93 MiB/s), first frame / after seek | 135.2 s / 137.1 s | **16.8 s / 20.1 s** |
| Paced reader, Big Buck Bunny 120 s | 133 stalls, 52.3 s stalled | **1 stall, 0.1 s** |
| Paced reader, `final.mp4` | 25 stalls, 82.2 s stalled | 5 stalls, 7.2 s |

| Dropbox | Off | On |
| --- | --- | --- |
| Big Buck Bunny (index at start), first frame / after seek | 8.3 s / 12.6 s | **5.9 s / 7.9 s** |
| Big Buck Bunny (index at end), first frame / after seek | 3.7 s / 10.4 s | **3.3 s / 7.2 s** |
| Playback after the first frame | 115–120 frames / 30 s | 120 frames / 30 s (max gap 0.3 s) |
| `final.mp4`, first frame / after seek | 3.7 s / 3.9 s | **3.4 s / 3.3 s** |
| Paced reader, Big Buck Bunny 120 s | 5 stalls, 6.8 s | **0 stalls** |
| Paced reader, `final.mp4` | 5 stalls, 7.6 s | 2 stalls, 3.3 s |

Index at start vs end: no meaningful difference once streaming is on (VLC reads the index wherever
it is; the agent fetches that region on demand, without read-ahead past it).

`final.mp4` averages 1.93 MiB/s, slightly above the measured line rate (~1.85 MiB/s), so a first
play cannot be stall-free without pre-buffering; replays from Dropbox's encrypted cache can.

Fake-provider VLC check (`vlc-seek-check.mjs`, NOT live; 1 s latency, 1.9 MiB/s, same video):
Google first frame 100.2 → 9.1 s, after seek 99.5 → 13.2 s; Dropbox 11.5 → 6.8 s / 13.8 → 9.3 s.
VLC's exact recorded read sequence (2,587 reads) replayed byte-exact (`replay-check.mjs`).

## Where the remaining time goes (not fixed in this batch)

- Opening a file: ~1.7–1.9 s per open (metadata request to the backend on every open); VLC opens
  a file several times.
- Dropbox: a cold read waits for the whole 4 MiB chunk (~0.9 s + ~2.2 s) before answering.
- Read-ahead starts only after two sequential reads; the first window after open/seek is cold.
- Bandwidth: ~1.85 MiB/s caps any first play; per-request provider latency ~1 s caps every seek.

## Batch 10.6: faster open and first bytes (ADR 0007), 2026-11-29

### Fake provider, same day, 10.5 agent vs 10.6 agent (NOT live)

`vlc-seek-check.mjs` with the fixture provider modelled on the live line (1000 ms before the first
byte of every response, 1.9 MiB/s per response), Big Buck Bunny (index at start), real-frame VLC,
streaming on, cold. "Before" = the frozen Batch 10.5 agent (commit bfa31ec) built in a worktree;
runs alternated. Spread over 2–3 runs per build was ≤ 0.1 s.

| First real frame | 10.5 | 10.6 |
| --- | --- | --- |
| Dropbox from the start | 7.03–7.13 s | **4.72–4.82 s** |
| Dropbox after a seek to 298 s | 9.74–9.76 s | **6.32–6.43 s** |
| Google from the start | 9.24 s | **8.04 s** |
| Google after a seek to 298 s | 13.16 s | **9.74 s** |

`stream-fixture-bench.mjs` (same fake line), streaming on: Dropbox scattered 4 KiB reads median
3110 → **2050 ms** (answered at the first bytes instead of after the 4 MiB chunk); Google 1264 →
**1004 ms**; sequential 24 MiB in 64 KiB reads: Dropbox 1.87 → 1.87–2.14 MiB/s, Google 2.18 →
2.06 MiB/s (12 instead of 9 provider requests: the small first window is split). All byte-exact.

Cold-seek traffic (`reliability-check.mjs`, fixture, 9 × 4 KiB, counters settled): Dropbox 9 chunks
both builds (the counter shows 8 for 10.6, see limitation below), Google 9 blocks (+ ≤ 1 MiB
read-ahead after the read at offset 0, not in that counter).

### Found while measuring (fixed before any live use)

1. Starting read-ahead on the first read put a second 4 MiB Dropbox request next to the one being
   read (on the live line connections share ~1.85 MiB/s). Read-ahead now waits while the block being
   read has > 2 MiB left to arrive.
2. **Seek regression 9.7 → 10.4 s (Dropbox, fake):** VLC opens and closes the file 5× before the first
   frame after a seek. With early answers each close cancelled the 4 MiB chunk it had started, so
   every reopen paid a new ~1 s provider wait and the chunk never reached the cache. A first fix kept
   each closed handle's read open; it held the account's 4 read slots and VLC failed with
   `too_busy` (no picture at all, fake). Final design: the shared chunk fetch itself finishes into the
   cache when an application started it (≤ 2 at a time, no read slot held) and the next reader joins
   it: seek 6.3–6.4 s, no `too_busy`.
3. The reliability check snapshotted counters while early-answered fetches were still finishing
   (counted late), which showed Google 13.1 MB for 9 seeks; with settled counters 3.7 MB vs 4.7 MB in
   10.5. The check now waits for the counters to settle.

### Where the remaining time goes (fake-provider timelines)

- **Google reopens:** VLC opens the file 5× while starting; each new handle has an empty memory
  buffer and Google has no persistent cache, so each reopen's read at offset 0 waits ~1 s again
  (≈ 5 of Google's 8 s). Sharing memory buffers between handles of the same file would remove most
  of it but changes ADR 0006's "one buffer per handle" rule: **needs the user's approval**.
- One provider wait (~1 s) per cold position is unavoidable; the index-at-end tail costs one more
  (tail prefetch not approved, not implemented).

### Live, same day: 10.5 agent vs 10.6 agent (2026-11-29)

Real Google Drive and Dropbox, the real desktop app, backend and H: mount; `video-bench.mjs`
(real-frame VLC + paced reader). Each round: Settings → Clear cache → Unmount → Mount, then the
bench. 10.6 ran first; 10.5 ran ~25 min later with the same app, its agent swapped for the frozen
10.5 jar via `HYPERDRIVE_AGENT_JAR` (confirmed from the agent process command line). One run per
build. As in Batch 10.5, the bench reads each file's header and runs the paced reader before VLC,
so Dropbox "from start" is partly warm (encrypted cache) in both rounds; `final.mp4` especially.

| VLC first real frame (live) | 10.5 | 10.6 |
| --- | --- | --- |
| Dropbox Big Buck Bunny, index at start: start / after seek | 7.6 s / 9.1 s | **3.7 s / 5.4 s** |
| Dropbox Big Buck Bunny, index at end | 3.6 s / 7.3 s | **0.9 s / 4.9 s** |
| Dropbox `final.mp4` | 3.5 s / 5.1 s | **0.7 s / 0.7 s** |
| Google Big Buck Bunny, index at start | 10.9 s / 20.7 s | **7.7 s / 12.9 s** |
| Google Big Buck Bunny, index at end | 13.8 s / 17.6 s | **11.8 s / 12.1 s** |
| Google `final.mp4` | 15.7 s / 22.2 s | **8.4 s / 8.8 s** |

| Live playback | 10.5 | 10.6 |
| --- | --- | --- |
| Frames per 30 s after the first frame (120 = full speed) | Dropbox 119–120, Google 111–120 | Dropbox 119–120, Google 119–120 |
| Paced reader, Big Buck Bunny 120 s | Dropbox 1 stall (7.5 s), Google 1 (0.8 s) | **0 stalls both** |
| Paced reader, `final.mp4` (1.93 MiB/s > line rate) | Dropbox 1 stall (10.9 s), Google 5 (23.7 s) | Dropbox 9 (5.5 s), Google 8 (4.2 s) |
| VLC errors | 0 | 0 |

Against the user's goal (Dropbox ~5 s → 1–2 s): Dropbox first frames are now 0.7–3.7 s (partly warm),
5 s after a seek into cold data; Google 7.7–11.8 s (≈ 12–13 s after a seek), still dominated by one
~1 s provider wait per VLC reopen (see above). `stream-bench.mjs` (open time, first byte) was not
re-run live in this batch. Integrity with 10.6 (`live-drive-check.mjs`): all HD-Test SHA-256 exact on both
providers, Dropbox admission revision-proven, Google 0 cache files (59/61, the 2 known `hd-empty.bin` items).

## Batch 10.7: shared Google buffers and tail prefetch (ADR 0008), 2026-11-29

Method: `vlc-seek-check.mjs` (fake provider: 1000 ms before the first byte of each response,
1.9 MiB/s per response; real agent, VFS, WinFsp mount and VLC real frames), streaming on, both
Big Buck Bunny files, 2 runs per step, cold (encrypted cache cleared before every VLC run). New
per-run metrics: provider requests and bytes as the fixture provider served them, bytes returned to
the drive, read amplification (provider bytes ÷ bytes VLC read), peak streaming-buffer memory and
peak agent working set (sampled every 0.2 s / 1 s), counted after a 3 s settle. Each change was
measured against the step before it; both showed an improvement and were kept.

| Google | 10.6 | + sharing | + tail prefetch |
| --- | --- | --- | --- |
| Index at start: first frame start / seek | 8.2–8.3 / 9.7 s | 2.9 / 2.5 s | **2.0 / 2.5–2.6 s** |
| Index at end: first frame start / seek | 11.6 / 12.1 s | 4.1 / 1.5 s | **2.0–2.1 / 1.5 s** |
| Provider requests per run | 17–23 | 3–6 | 6–7 |
| Provider bytes per run | 4.4–5.0 MiB | 1.5–2.7 MiB | **0.75–1.67 MiB** |
| Read amplification | 5.6–9.9× | 2.0–5.3× | **1.0–3.3×** |
| Peak buffer / agent working set | 3.7–4.2 / 131–161 MiB | 2.2–4.2 / 130–145 MiB | 2.7–3.2 / 132–145 MiB |

| Dropbox | 10.6 | + sharing (no effect, not shared) | + tail prefetch |
| --- | --- | --- | --- |
| Index at start: first frame start / seek | 4.7–4.8 / 6.4 s | 4.9 / 6.4 s | **3.6–3.7 / 6.4 s** |
| Index at end: first frame start / seek | 5.0 / 6.2–6.3 s | 4.9 / 6.2 s | **3.8–4.5 / 6.2–6.3 s** |
| Provider requests / bytes per run | 2–4 / 7.67–11.67 MiB | same | same |
| Read amplification | 13.3–15.4× | 15.2–16.1× | 14.5–15.9× |
| Peak buffer / agent working set | 13–21 / 223–323 MiB | 15–23 / 203–299 MiB | 17.5–25.5 / 190–291 MiB |

Why: VLC opens a file 5–6× while starting and 22 of 24 opens overlapped another open handle of the
same file (`perf mounted-open-handles`), so sharing removed one ~1 s Google wait per reopen. The
tail prefetch starts the index fetch at open instead of when VLC jumps there. Dropbox provider bytes
did not grow: VLC reads the last chunk in either case, now earlier. Dropbox amplification is high
by design (4 MiB cache chunks for ~0.5–0.9 MiB read before the first frame).

### Batch 10.7 live (real Google Drive / Dropbox, 2026-11-29)

Same method as the 10.5/10.6 live rounds (`video-bench.mjs`, real-frame VLC + paced reader; cache
cleared, unmount, mount before the round). One run. Build: 10.7 before the "read tail kept for the
cache" fix (see ADR 0008).

| VLC first real frame (live) | 10.5 | 10.6 | 10.7 |
| --- | --- | --- | --- |
| Google Big Buck Bunny, index at start: start / seek | 10.9 / 20.7 s | 7.7 / 12.9 s | **2.5 / 3.7 s** |
| Google Big Buck Bunny, index at end | 13.8 / 17.6 s | 11.8 / 12.1 s | **3.2 / 2.7 s** |
| Google `final.mp4` | 15.7 / 22.2 s | 8.4 / 8.8 s | **2.9 / 3.2 s** |
| Dropbox Big Buck Bunny, index at start | 7.6 / 9.1 s | 3.7 / 5.4 s | **3.6 / 4.9 s** |
| Dropbox Big Buck Bunny, index at end | 3.6 / 7.3 s | 0.9 / 4.9 s | 3.0 / **3.5 s** (start regressed, fixed since) |
| Dropbox `final.mp4` | 3.5 / 5.1 s | 0.7 / 0.7 s | 0.8 / 0.7 s |

Paced reader, Big Buck Bunny 120 s: 0 stalls on both providers. `final.mp4` (above the line rate):
Dropbox 9 stalls / 5.5 s → 5 / 2.9 s; Google 8 / 4.2 s → 3 / 0.8 s. Full-speed playback after the
first frame (119–120 of 120 frames / 30 s), 0 VLC errors. The Dropbox index-at-end start regression
was caused by the tail prefetch being cancelled after the bench's header read had used it; fixed
(ADR 0008) and pending a live re-measure.

### Batch 10.7 live, final build (2026-11-29)

Same method; cache cleared, unmount, mount before the round; Dropbox re-checked in a second round
after clearing the cache. Network baseline at the time: 1.6–1.8 MiB/s, provider first byte
~0.3–0.7 s (`net-baseline.mjs`).

| VLC first real frame (live) | 10.5 | 10.6 | 10.7 final (Dropbox: two rounds) |
| --- | --- | --- | --- |
| Google Big Buck Bunny, index at start: start / seek | 10.9 / 20.7 s | 7.7 / 12.9 s | **3.4 / 3.9 s** |
| Google Big Buck Bunny, index at end | 13.8 / 17.6 s | 11.8 / 12.1 s | **3.5 / 1.9 s** |
| Google `final.mp4` | 15.7 / 22.2 s | 8.4 / 8.8 s | **3.0 / 2.7 s** |
| Dropbox Big Buck Bunny, index at start | 7.6 / 9.1 s | 3.7 / 5.4 s | **3.1–3.2 / 4.7 s** |
| Dropbox Big Buck Bunny, index at end | 3.6 / 7.3 s | 0.9 / 4.9 s | **0.7 / 3.8–4.1 s** |
| Dropbox `final.mp4` | 3.5 / 5.1 s | 0.7 / 0.7 s | 0.7–0.9 / 0.7–0.8 s |

Full speed after the first frame everywhere (119–120 of 120 frames / 30 s), 0 VLC errors. Paced
reader, Big Buck Bunny 120 s: Google 0 stalls; Dropbox **19 stalls / 33 s in the first round, 0 in
the re-check** (cache cleared again) — the code showed 0 stalls on the fake provider too, so the first
result is recorded as a line/provider slowdown during that window, not explained further.
`final.mp4` (above the line rate): Dropbox 6–7 stalls / 2.6–4.6 s, Google 4 / 2.0 s.

Also observed live (by accident, without logs): signing out in the middle of the bench unmounted
the drive; the running reads failed with errors in VLC (no hang, no wrong bytes) and the agent kept
running — the designed logout behavior.

### Live slowdown report after Batch 11 (2026-11-29, investigated)

The owner saw 30–40 s to start videos on both providers. Findings, in order:

| Measurement | Healthy (morning) | During the report | After the upload finished |
| --- | --- | --- | --- |
| Download (speed.cloudflare.com, 1 connection) | 1.6–1.8 MiB/s | **0.7–0.9 MiB/s** | 1.80 MiB/s |
| TCP connect to the provider hosts | 45–95 ms | **180–465 ms** | normal |
| Google / Dropbox request on a warm connection | ~0.6 / ~0.34 s | 0.9–1.9 / 0.66–1.7 s | ~0.62 / ~0.33 s |
| Upload traffic on the active adapter | — | **~2 MiB/s** continuous | — |

Cause: a 4.5 GiB browser upload saturating the uplink (bufferbloat delays every download), with
the Cloudflare WARP VPN active and the Dropbox desktop app syncing; the backend logged 89 "could not
be reached" provider failures between 15:32 and 16:07. The code was not slower: the fake-provider
VLC check of the same build gave Google 2.0 / 2.5 s and Dropbox 3.6 / 6.3 s (identical to the end
of Batch 10.7). After the upload: live first frame (`live-first-frame.mjs`, real VLC frames)
Google 3.0 s / 3.2 s after a seek, Dropbox 3.1 s after a seek and 8.4 s for the first start after
the Batch 11 Disconnect test had purged its encrypted cache (not re-measured cold).

Also investigated: a user video in the connected Dropbox (not opened or listed by us; only the
agent's timing log was read): 1,370 reads, none waiting more than 2.9 s, provider bodies at
~1.3 MiB/s, no errors; the player buffered between requests. Likely its bitrate exceeds the
line's ~15 Mbit/s (game recordings are often 20–50+ Mbit/s), which no streaming approach can play
smoothly on first play; replay from the encrypted cache or a local copy are the workarounds.

Mitigation advice given (outside HyperDrive): limit uploads below the uplink (Dropbox / Google
Drive for desktop bandwidth settings, Windows `New-NetQosPolicy` throttle, router QoS/SQM), pause
syncs or upload overnight, avoid the VPN while streaming.

Diagnostic mistake recorded: PowerShell `Test-Path` treats the `[…]` in account folder names as
a wildcard; use `-LiteralPath` (or node) when checking paths on the drive.

## Batch 25: faster start and seek (ADR 0015, 2026-12-09)

Owner report: videos from H: were slow to start and lagged. Design and reasons:
[ADR 0015](adr/0015-faster-seeks-google-cache-and-warm-connections.md).

**Fake provider only** (`vfs/tests/vlc-seek-check.mjs`, real WinFsp drive + VLC real frames, cold, 1 s
provider latency, 1.9 MiB/s, new `HD_SHARED=1` = one shared line for all responses; Big Buck Bunny
index-at-start / index-at-end, seek to 298 s). "Before" = current main (`85c6f92`) with the same fixture
(worktree), "after" = branch `batch-25-playback-speed`. Time to the first real picture, in seconds;
VLC itself adds about 1 s and varies by about 1 s between runs.

| | Before (2 rounds × 2 videos) | After (3 rounds × 2 videos) |
| --- | --- | --- |
| Google start | 2.42 – 2.53 | 2.21 – 2.53 (one outlier 4.23: every read answered at once, the delay was in VLC) |
| Google after a jump | 1.51 – 2.82 | 1.52 – 2.94 |
| Dropbox start | 5.53 – 6.02 | 2.32 – 2.73 |
| Dropbox after a jump | 7.43 – 7.50 | 1.61 – 2.12 |

- Dropbox gains the most: no wait for the head of a 4 MiB chunk, and VLC's reopens share the buffer.
- Google on the fake line was already close to one provider round trip (+ VLC); its gains are the
  warm connection (live only: the fake has no TLS setup) and the encrypted cache for replays and seeks
  back.
- Same run: fixture-mount 24/24, agent-mount 13/13, content-mount 44/44 (byte-exact), app-compat 0
  failed, reliability 0 failed; agent tests 215, desktop tests 379.
### Batch 25 live (real Google Drive / Dropbox, 2026-12-09)

Same method as the earlier live rounds: `video-bench.mjs` (real-frame VLC, software decoding, then a 30 s
paced reader), HD-Stream test videos only, owner's app (`npm run dev`), Settings → Clear cache → turn H:
off / on → cold round, then a warm round on the same cache. "Before" = the same morning on main
(`85c6f92`, measured live the same morning; "–" = not recorded); run 1 = branch without completion
fills (~06:00Z); run 2 = branch `5926f68` with completion fills (~08:30Z). Time to the first real picture,
seconds (VLC adds ~1 s and varies by ~1 s).

| Cold | Before (main) | Run 1 | Run 2 |
| --- | --- | --- | --- |
| Dropbox bbb (index at start) start / seek | 3.7 / 12.0 | 2.1 / 3.2 | 2.4 / 2.9 |
| Dropbox bbb (index at end) start / seek | – / 4.4 | 2.6 / 4.1 | 2.6 / 3.9 |
| Dropbox final.mp4 start / seek | – | 0.7 / 0.7 | 1.0 / 1.3 |
| Google bbb (index at start) start / seek | 3.4 / 5.8 | 3.7 / 3.1 | 1.9 / 2.6 |
| Google bbb (index at end) start / seek | 4.1 / – | 3.0 / 3.2 | 3.1 / 3.0 |
| Google final.mp4 start / seek | – | 1.7 / 7.0 | 1.0 / 1.2 |

| Warm (replay) | Run 1 | Run 2 |
| --- | --- | --- |
| Dropbox bbb (index at start) start / seek | 2.9 / 5.1 | 1.3 / 3.2 |
| Dropbox bbb (index at end) start / seek | 2.1 / 4.5 | 1.1 / 2.9 |
| Dropbox final.mp4 start / seek | 0.7 / 0.7 | 0.9 / 1.2 |
| Google bbb (index at start) start / seek | 1.6 / 3.9 | 0.9 / 3.0 |
| Google bbb (index at end) start / seek | 3.0 / 3.5 | 0.9 / 2.6 |
| Google final.mp4 start / seek | 0.7 / 0.7 | 1.0 / 1.3 |

- VLC errors 0 in every round; after the first picture playback ran at full speed (longest gap ≤ 0.4 s).
- Paced reader (run 2): Big Buck Bunny 0 stalls on both providers (cold 120 s, warm 30 s). final.mp4
  (1.93 MiB/s, at the line's limit) cold: Dropbox 7 stalls / 3.1 s, Google 2 stalls / 2.8 s (run 1:
  Dropbox 2 / 10.2 s, Google 1 / 0.1 s); warm: 0 stalls on both.
- Completion fills seen live: the chunk holding the middle-seek point (chunk 14 of bbb) was stored out of
  play order right after the cold round's seek; the encrypted cache held 78 chunks after the cold round
  and 80 after the warm one. Google chunks: every admission `responseRev=checked-after admission=stored`.
- The warm "replay is slower than the first play" gap from run 1 is gone (Dropbox start 2.1–2.9 s →
  1.1–1.3 s). Warm seeks to the middle still take 2.6–3.2 s although the data is cached; the cause was
  not measured (no DEBUG log in this run; VLC's own seek work is the likely part).
- Result labels: **Passed live** (owner's real accounts, this PC, one cold + one warm round per run).
