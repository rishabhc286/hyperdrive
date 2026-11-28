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
