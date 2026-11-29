# Verification record (Batch 10)

What has been verified, how, and with what evidence. Nothing is "Passed live" unless it ran against
the real thing named: real Google/Dropbox for provider items, the real Windows component for OS
items. The OAuth setup runbook is [live-verification.md](live-verification.md); this page is the
record. Evidence is sanitized: sizes, hashes, timings, statuses; never tokens or file contents.

**Status values:** **Passed live** · **Passed with fixture only** (real WinFsp mount, real VFS, real
agent, real Windows apps, but the TEST-ONLY fixture provider and a local stand-in backend instead of
Google/Dropbox) · **Passed with mocks only** (unit/integration tests with fakes) · **Failed** ·
**Not executed** (with the blocker).

**Live setup (2026-11-28):** a dedicated Google Cloud project in Testing mode (sign-in account and a
separate Drive test account as test users; scopes openid/email/profile/drive.readonly) and a Dropbox
development app (account_info.read, files.metadata.read, files.content.read). Secrets live only in
`%USERPROFILE%\hyperdrive-dev-env.ps1` (outside the repo, user-only ACL); never printed. Test files:
the non-sensitive `HD-Test` set with a local SHA-256 manifest, uploaded to both clouds (inside a
`HyperDrive-test-files` folder). Live runs: `vfs/tests/live-drive-check.mjs`,
`live-latency-check.mjs`, `live-lifecycle-observer.mjs` against the real desktop app, backend and
providers. The connected Drive also holds the user's own files; checks touched only `HD-Test`, and
no other names are recorded.

## How earlier evidence was obtained

| Batch | Evidence kind |
| --- | --- |
| 1–5 | Unit/integration tests (fake Google OIDC, fake Dropbox, Testcontainers PostgreSQL); agent smoke test with the real jar |
| 6–7 | Agent tests against local mock provider servers; ChunkCache tests with a fake reader |
| Checkpoint | **Live:** Windows `safeStorage` key wrapping/recovery (no cache hit); everything else mocks |
| 8 | Real WinFsp mount with fixture data; real agent + VFS against a stand-in backend |
| 9 | Real WinFsp mount, real agent + VFS, **fixture provider** (`content-mount-check.mjs`) |
| 10 | Adds: real-mount reliability check, real applications on the mount (synthetic files via the fixture provider), real Electron safeStorage + encrypted cache hit, dependency scans |

## Verification matrix

### Accounts and sessions

| Check | Status |
| --- | --- |
| First Google sign-in and username onboarding | **Passed live** (2026-11-28) |
| Returning sign-in reaches the same account | Not executed live (user to check); Passed with mocks only |
| Session refresh | **Passed live**: 4 refresh-token rotations recorded for the one session during the run (app restarts and 15-min access-token expiry) |
| Logout | Not executed live (user to check); Passed with mocks only |
| Google Drive connection separate from sign-in | **Passed live** (sign-in with one Google account, Drive connected with another) |
| Dropbox connection separate from sign-in | **Passed live** |
| Reconnect after the Testing-mode 7-day refresh-token expiry | Not executed (needs 7 days) |

### Browsing

| Check | Status |
| --- | --- |
| Real root and nested folders, both providers | **Passed live** (app and drive; nested file SHA-256 equal on both) |
| Pagination (folder larger than one provider page) | **Passed live**: 250-file folder listed completely on both providers |
| Unicode name | **Passed live** (`Résumé 日本語 ✓.txt`, both providers, SHA-256 equal) |
| Trailing dots/spaces, reserved names, case-only and exact duplicates | Not executed live (such names can only be created in the providers' web UIs; not done); Passed with fixture only |
| Native Google documents and shortcuts shown honestly as unsupported | Not executed live with dedicated test items; Passed with mocks/fixture |

### Reads

| Check | Status |
| --- | --- |
| Offset 0, nonzero offset, final partial range, EOF (both providers) | **Passed live through the mounted drive** (`hd-small.bin`: 100 B at 0, 500 B at 100, 100 of 500 B at 900, 0 B at 1000). The app's "Verify file read" button itself: not executed live |
| Zero-byte file | **Passed live** on Google Drive; Dropbox copy has no `hd-empty.bin` (not uploaded by the web uploader, to be confirmed by the user) |
| File > 4 MiB through the drive | **Passed live** (5 MiB and 7 MiB files, both providers; read across the 4 MiB chunk boundary exact) |
| File > 4 GiB through the drive | Not executed live (no > 4 GiB test file uploaded); Passed with fixture only (5 GiB + 777 B) |
| SHA-256 of a full copy out of the drive equals the original | **Passed live, both providers**: all 12 (Google) / 11 (Dropbox) test files read in full, plus CopyFile of `hd-5mib.bin` |

### Cache

| Check | Status |
| --- | --- |
| Dropbox revision proof on partial downloads (`Dropbox-API-Result` on 206) | **Passed live: Dropbox proves the revision.** Requested `rev:`-pinned ranges of `hd-5mib.bin` (bytes 0–4,194,303 and 4,194,304–5,242,879) were **admitted**: two encrypted chunk files appeared (4,194,336 B and 1,048,608 B = chunk + 32 B AES-GCM overhead). The agent admits only when the 206 response's `Dropbox-API-Result` carries the requested `rev` and size, so the proof was present. The returned bytes' SHA-256 equal the local original for all three ranges read, including a range answered from the cache. Before the Batch 10 fix no session key reached the agent for mounted reads, so nothing was cached |
| Google: no persistent content written | **Passed live**: 0 cache files before and after every Google read |
| No plaintext content files in the cache directory | **Passed live**: a 4 KiB run of `hd-5mib.bin` searched in every live `.hdc` file: not found (and in the fixture/DPAPI check) |

### Windows key protection

| Check | Status |
| --- | --- |
| Real Electron `safeStorage`/DPAPI: create key, restart, recover the same key | **Passed live** (Electron 45.4.1, separate processes; fingerprint equal; wrapped blob starts `v10`; no plaintext key or user id in the file) |
| Read an eligible cached chunk after restart | **Passed live** for key + cache (encrypted cache **hit**, exact SHA-256); provider was the fixture |
| Corrupted / truncated / missing key file | **Passed live**: a new key, the user's old entries purged (never decrypted with a wrong key), reads keep working (miss → admitted again) |
| OS protection unavailable → disk cache disabled, uncached reads work | Passed with mocks only (DPAPI can't be made unavailable on this machine) |

Note: an *unreadable* key is replaced rather than disabling the cache; caching is disabled only when
OS protection is unavailable. Both fail safe: no cached data is ever decrypted with a wrong key.
**DPAPI protects the key against other Windows users and offline disk access, not against software
running as the same Windows user.**

### Lifecycle (all on a real mount; provider = fixture)

| Check | Status | Evidence |
| --- | --- | --- |
| Unmount while a read is in progress | **Passed live** (and with fixture) | live: the in-flight Google read was cancelled (agent `cancelled`, VFS `unmounting`), the drive was gone within 2 s, the agent closed 2 read handles and revoked the capability; after Mount, reads succeeded again |
| Logout / account disconnect during a large read | Not executed live (the user chose to run these themselves; results not recorded); the same agent paths Passed with mocks |
| Agent killed mid-read | Passed with fixture only | read failed after 3 ms; VFS self-unmounted (`agent-unreachable`) after ~37 s |
| VFS killed mid-read | Passed with fixture only | drive letter removed by WinFsp/Windows |
| Desktop ("Electron") process killed | Passed with fixture only; live partially | fixture: VFS and agent exited by themselves in 848 ms. Live: stopping the dev app three times (process-tree stop) left no drive, VFS or agent JVM. A Task Manager kill of only the Electron process: not executed |
| Backend stopped mid-read | Passed with fixture only | reads on an open file continued (512 MiB completed); a new open failed in 6 ms; after restart the same file opened |
| Network disconnected mid-read, then restored | Passed with fixture only | read failed after 618 ms (no hang, no zero-fill); new open after restore exact. Live: not executed (the PC is on Ethernet; toggling Wi-Fi had no effect; the user will check) |
| Provider token expiry during a long read → one renewal | Passed with fixture only | a 100 s credential was renewed exactly once during a 5 GiB read |
| No orphaned agent/VFS, no stuck mount, only owned processes terminated | Passed with fixture only; one defect fixed (javapath launcher, below) | |

### Electron-driven live flows

| Check | Status |
| --- | --- |
| Mount/unmount from the real desktop UI with a signed-in user | **Passed live** (several cycles) |
| Read-only enforcement on the live drive (create, delete, mkdir) | **Passed live** |

## Tested applications (synthetic, non-sensitive files via the fixture provider)

`vfs/tests/app-compat-check.mjs`. All passed. "Agent reads" counts only reads that reached the
agent; repeated reads answered by **Windows' own cache never reach the VFS** and aren't counted.
"Cache" is the agent's encrypted cache (Dropbox only).

| Application (how driven) | What | Agent reads | Provider B | Agent cache B | Errors |
| --- | --- | --- | --- | --- | --- |
| Explorer shell (COM property system) | Properties: real size | 0 | 0 | 0 | – |
| Explorer shell (`CopyHere`, the Explorer copy engine) | Copy 7.06 MB out, SHA-256 equal | 7 | 7,056,044 | 1,048,576 | – |
| Explorer zip folder (`zipfldr`) | List a ZIP on the drive | 79 | 60,113 | 218 | – |
| Explorer shell (`IShellItemImageFactory`) | Thumbnail request returns (no hang), 575 ms | 2 | 107,387 | 41,851 | – |
| Windows Imaging Component | Decode PNG / JPEG (Dropbox), JPEG (Google) | 76 / 35 / 37 | 191,298 / 0 / 227,120 | 255,817 / 119,733 / 0 | – |
| Microsoft Edge (headless) | Open and print `doc.pdf` (30 pages), Dropbox and Google | 2 / 2 | 95,868 / 95,868 | 94,844 / 0 | – |
| VLC 3 (dummy interface, no output devices) | Play MP4 from start, seek to 30 s, back to 5 s (Dropbox and Google) | 65–69 each | see log | see log | – |
| VLC 3 | Play/seek a 7 MB WAV | 66–95 | 0 (cached) | ~650 KB each | – |
| VLC + CopyFile concurrently | Two apps read the same file; copy SHA-256 equal | 95 | 0 | 7,700,672 | – |
| .NET `File.ReadAllText` | Read a UTF-8 text file exactly | 327 | 1,328,888 | 1,392,112 | – |

### Live applications (real Google Drive / Dropbox files through the drive)

| Application (how driven) | Google Drive | Dropbox |
| --- | --- | --- |
| Windows Imaging Component (decode `hd-test.png`) | Pass | Pass |
| Explorer zip folder (list `hd-test.zip`) | Pass | Pass |
| Microsoft Edge headless (open + print `hd-test.pdf`) | Pass (9.0 s) | Pass (3.2 s) |
| VLC dummy interface (open, seek 0/30/5 s in `hd-test.mp4`) | Pass, 37–44 s each (uncached; see measurements) | Pass, 40–49 s uncached → **0.2–1.5 s** with the cache working |
| VLC dummy interface (`hd-test.wav` from 25 s) | **Failed: > 90 s** (uncached small reads) | Failed uncached; **0.2 s** with the cache working |

VLC with dummy outputs reaches end-of-stream without real-time playback; its verbose log is
identical for the local original and the drive file (mp4 demux, frames decoded, EOF, 0 errors).
Visible playback in a player: not tested.

**Not tested (no compatibility claimed):** interactive use of Notepad, Paint, Photos, Acrobat,
Windows Media Player, Explorer drag-out, the Explorer preview pane, Office, memory-mapped workloads,
byte-range locks. Manual steps are in the checklist below.

**Observed system behavior:** Windows Defender real-time protection is on and scans files when they
are opened (~128 KiB extra agent reads per open). Windows Search is running; HyperDrive volumes are
not in its indexed locations by default, and no indexer reads were observed in the counters.

## Measurements (this PC, fixture provider over loopback; not cloud figures)

These isolate HyperDrive's own overhead. Real provider latency and bandwidth will dominate live and
are **not measured** (no credentials).

| Metric | Dropbox path (encrypted cache) | Google path (uncached) |
| --- | --- | --- |
| First byte (open + first 4 KiB, cold) | 159 ms | 18 ms |
| Cold seek, 4 KiB (median / max of 8) | 68 / 73 ms | 3.7 / 4.2 ms |
| Sequential read (buffered, 1 MiB app reads) | 88 MiB/s over 5 GiB | 189 MiB/s over 512 MiB |
| Read amplification, random 4 KiB | **1024×** (each cold read fetches its whole 4 MiB chunk) | 1.0× |
| Read amplification, sequential | 1.00× (each chunk fetched once) | 1.00× |
| Memory during a 5 GiB read (working set) | agent JVM 362–407 MiB, VFS 12–14 MiB, both flat | – |

The Dropbox random-access cost is by design (Batch 7: whole-chunk caching) and matters for video
seeking: each cold seek on Dropbox downloads up to 4 MiB (8 MiB across a boundary).

### Live measurements (this PC, real providers, 2026-11-28)

| Metric | Google Drive (uncached) | Dropbox, uncached (before the fix) | Dropbox, encrypted cache |
| --- | --- | --- | --- |
| Open a file (backend metadata + first credential use) | 1.7 s | 1.9 s | 1.5 s |
| Each read that reaches the provider | ~1.1 s (0.97–1.17) | ~1.1 s (1.05–1.59) | first read of a chunk 4.9 s (whole 4 MiB) |
| Scattered 4 KiB reads, median | 1,087 ms | 1,145 ms | **19 ms** |
| Sequential 2 MiB in 64 KiB reads | 0.05 MiB/s | 0.05 MiB/s | **2.72 MiB/s** |
| Full-file first read (readFile) | 0.29–0.38 MiB/s | 0.33–0.36 MiB/s | – |
| Reference: one complete new HTTPS request (curl, unauthenticated) | 0.28 s | 0.63–1.23 s | – |

HyperDrive's local overhead per read is ~4 ms (fixture); the rest is provider round-trip time. With
no read-ahead (by design) and no Google cache (by rule), every small uncached read costs one
provider request, so applications that read in many small pieces are slow on Google Drive.

## Defects found in Batch 10

| # | Defect | Severity | Status |
| --- | --- | --- | --- |
| 1 | **Orphaned JVM:** with `java` resolved from PATH to Oracle's `javapath` launcher, killing the owned child killed only the launcher; a hung agent JVM survived (reproduced: 1 JVM left) | Medium (stuck agent, data-dir lock) | **Fixed:** on Windows a forced stop ends the owned child's process tree by PID (`System32\taskkill.exe /PID n /T /F`, absolute path, never by name); reproduced fix: 0 JVMs left. Unit tests for the argv |
| 2 | **Overstated provider-byte counters:** reads sharing one in-flight chunk fetch each reported the whole chunk (7 MB copy showed 18–21 MB "downloaded"; real traffic was 7 MB) | Low (UI/metrics accuracy) | **Fixed:** a shared fetch's bytes are attributed to exactly one waiting read. Regression test: 4 waiters report 4 MiB, not 16 MiB |
| 3 | **Possible renewal loop:** a credential with < 2 min left requested a background renewal on every read; a short-lived answer would repeat it | Low (no current trigger: the backend guarantees ≥ 5 min) | **Fixed:** at most one renew-ahead per account per minute. Regression test |
| 4 | Test-harness issues (not product): quiet Maven output hid a test compile error; `java` stub measured instead of the JVM; top-level `await app.whenReady()` deadlocks an Electron ESM main | – | Fixed in the harnesses |

| 5 | **Live: agent cut off every request after 5 s.** The JDK server's `maxReqTime`/`maxRspTime` (which run until the response headers are sent) were set to the desktop's 5 s request timeout. The renewal long poll (25 s) was cut off, so Dropbox was never asked for a credential, and slow mounted reads failed with WinHTTP 12152 / "unexpected network error". In-process tests never saw it (the property is read once per JVM; fixture runs used 30 s) | **High** (Dropbox reads failed live) | **Fixed**: 120 s backstop above every handler's own bound. Regression test in a real separate agent process (failed at ~6 s before, passes now) |
| 6 | **Live: mounting never started the cache session**, so every mounted Dropbox read bypassed the encrypted cache (`cache_key_unavailable`) unless Verify read or the cache page had run | Medium (no caching, ~50× slower Dropbox reads) | **Fixed**: the coordinator hands the key to the agent before mounting (best effort; uncached if unavailable). Tests |
| 7 | **Diagnosability:** agent and VFS diagnostics were kept only in memory, so a live read failure couldn't be explained | Low | **Fixed** for development builds: redacted lines are mirrored to the main-process console. Packaged builds unchanged |

**Open (known, not fixed in this batch):** **uncached reads cost one provider round trip each (~1 s live), so Google Drive is slow
for small-read applications (VLC WAV seek timed out)**; Google same-size modification not detected
(documented design limit); Dropbox random-read amplification (design); blocking callbacks up to 45 s; per-read
application cancellation not propagated; Disconnect unmounts the whole drive; files shown offline.

## Security review (Batch 10)

| Area | Finding |
| --- | --- |
| Secrets in logs | Reviewed backend/agent/desktop log statements: ids, codes and class names only. Identity-validation messages are fixed strings. Checks assert no capability, grant, token, `hdf_`/`hdh_` handle or key path in agent/VFS output |
| Command lines | Agent: `java -jar <path>` / test classpath, secret on stdin; VFS: no arguments, capability on stdin. Nothing secret in argv or environment |
| IPC | Renderer receives states, counters and codes only (checked preload and every `webContents.send`) |
| URLs | Authorization URLs carry one-time state (by design, opened in the system browser); no tokens in any URL |
| Scopes | Mount capability: only `/local/v1/vfs/*` capability routes. Read handle: one file, one generation, plus capability and unexpired grant. Agent launch secret: admin routes only, never accepted on capability routes and vice versa (tests) |
| Isolation | Foreign account/file ids → 404 at the backend; cache keys and file names per user/account/revision; tests cover cross-account handles |
| Cache paths | File names are validated hex patterns (`<32 hex>-<64 hex>.hdc`) under fixed directories; no path ever comes from a request |
| Loopback | Agent binds 127.0.0.1 with Host/Origin checks; backend defaults to 127.0.0.1:18080; desktop sign-in listener 127.0.0.1; VFS has no listener |
| Electron | `nodeIntegration:false`, `contextIsolation:true`, `sandbox:true`, `webSecurity:true`, `webviewTag:false`, navigation/IPC restricted to the app's renderer origin (unchanged) |
| Process termination | Only owned children (now including the owned child's own process tree, by PID); never by name |
| Wording | UI/docs say Disconnect deletes stored access locally and does not revoke at the provider; "Revoke access" reports only what Dropbox confirmed; cache deletion doesn't claim secure erase; encryption claims match DPAPI's actual scope |

**Dependency scans (2026-11-27):**

| Component | Tool | Result |
| --- | --- | --- |
| Desktop (npm, incl. Electron) | `npm audit` | 0 known vulnerabilities |
| Backend + agent (84 resolved Maven runtime artifacts) | OSV database (`api.osv.dev` batch query; names and versions only) | 0 with known advisories |
| Native: nlohmann/json 3.11.3, WinFsp 2.1 | – | **Not scanned automatically** (no OSV package ecosystem); unresolved: check their GitHub security advisories before release |
| Maven test-scope dependencies (Testcontainers, JUnit) | – | Not scanned (not shipped) |

## Manual QA checklist (repeat for each release candidate)

Use dedicated test accounts and the non-sensitive files from [live-verification.md §2](live-verification.md#2-test-files).
Record only sizes, hashes, timings and statuses.

**Automated, on this PC (no credentials needed):**

```powershell
cd agent; .\mvnw.cmd verify; .\mvnw.cmd -q dependency:build-classpath "-Dmdep.outputFile=target/fixture-classpath.txt"; cd ..
node vfs\tests\fixture-mount-check.mjs vfs\build\hyperdrive-vfs.exe
node vfs\tests\agent-mount-check.mjs agent\target\hyperdrive-agent.jar vfs\build\hyperdrive-vfs.exe
node vfs\tests\content-mount-check.mjs agent vfs\build\hyperdrive-vfs.exe
node vfs\tests\reliability-check.mjs agent vfs\build\hyperdrive-vfs.exe     # ~4 min
node vfs\tests\app-compat-check.mjs agent vfs\build\hyperdrive-vfs.exe      # needs Edge and VLC for those rows
node vfs\tests\key-protection-check.mjs agent desktop                       # real Electron safeStorage
```

**Live, with the app (after the OAuth setup):**

1. Sign in (new HyperDrive account) → username → sign out → sign in again: same username.
2. Connect Google Drive (a different test Google account) and Dropbox; both "Connected".
3. Browse root and `/HD-Test/nested/` on both; open a folder with > 200 entries; check the
   special-name folder (Unicode, `CON`, trailing dot, `a.txt`/`A.TXT`, duplicates).
4. Verify file read on `hd-small.bin` at offsets 0, 100, 900 and 1000 (EOF) on both providers;
   compare SHA-256 with the local file.
5. Dropbox: Verify file read across the chunk boundary twice; fill in the §4 cache record.
6. Mount → Explorer: copy `hd-5mib.bin` out of each account; `Get-FileHash` vs the original.
7. Open `hd-test.pdf` in Edge and Acrobat and scroll; open `hd-test.mp4` in VLC and in Media Player,
   play, seek forward and back; open an image in Photos/Paint; a text file in Notepad; open a ZIP
   in Explorer; select files with the preview pane on (Explorer must stay responsive).
8. During a large copy: sign out (copy fails, drive unmounts); repeat with Disconnect; repeat with
   Unmount; repeat with Wi-Fi off, then on (copy fails; a new copy works).
9. Task Manager: end the HyperDrive desktop process during a copy → drive disappears, no
   `hyperdrive-vfs.exe` or HyperDrive `java.exe` remains.
10. Note the card's counters after each step; compare "Downloaded from the cloud" with file sizes.

## Remaining unverified items

Everything in the matrix marked Not executed, chiefly: returning sign-in and logout (user to
check), logout/disconnect during a live read, real network loss (Ethernet), a Task Manager kill of
the app, files > 4 GiB on a real provider, special-character names created in the web UIs,
Verify-read button live, interactive applications (Notepad, Photos, Acrobat, Media Player, preview
pane, drag-out), and the 7-day Testing-mode reconnect.

## Batch 10.5 streaming (2026-11-28)

| Check | Result |
| --- | --- |
| SHA-256 of all HD-Test files through the drive with read-ahead on, both providers | **Passed live** |
| Offsets / final partial / EOF / 4 MiB boundary with read-ahead on | **Passed live** |
| Cache rules unchanged: Dropbox revision-proven admission; Google writes no cache file | **Passed live** |
| VLC real-frame playback from start and after seek, index at start and end, both providers | **Passed live** (numbers in performance.md) |
| Several minutes smooth playback | Paced reader 120 s live: Google 1 stall (0.1 s), Dropbox 0; VLC watched 30 s per run at full speed. Longer VLC sessions: **Not executed** |
| Memory limits, no leaks after close/unmount/revoke, cancellation, seek-away, `file_changed`, single renewal, 429/403/5xx back-off | **Passed with mocks only** (unit tests) and **Passed with fixture only** (stream-fixture-bench) |
| 429 + Retry-After from a real provider | **Not executed** (no rate limit was hit live) |
| Logout / disconnect / agent restart during read-ahead, live | **Not executed live** (unit + fixture only) |

## Batch 10.6 faster open and first bytes (2026-11-29)

| Check | Result |
| --- | --- |
| Metadata reuse: same checks, per generation/account, expiry, forget on file_changed/not_found, disconnect, old backend fallback | **Passed with mocks only** (VfsReadServiceTest +3) |
| Backend listing carries providerRevision/canDownload, no personal fields | **Passed with mocks only** (MetadataGrantTest, Testcontainers PostgreSQL) |
| Early answers: prefix only after header validation, never partial towards the VFS, failure after prefix never stored, close/cancel | **Passed with mocks only** (StreamBufferTest +7, ChunkCacheTest +5) |
| Started chunk finishes into the cache after its readers left; read-ahead never does; unmount cancels | **Passed with mocks only** (ChunkCacheTest) |
| Real WinFsp mount, fixture provider: fixture 24/24, agent 13/13, content 44/44 (old-backend path), app-compat 22/22, reliability 21/21, stream bench 19/19, VLC real-frame 8/8 | **Passed with fixture only** |
| Backend outage: a just-listed file opens from recent metadata (exact bytes); a file without recent metadata fails in bounded time | **Passed with fixture only** |
| Live VLC real-frame start/seek, both providers, 3 videos, 10.6 vs frozen 10.5 the same day (numbers in performance.md) | **Passed live** (every case faster; full-speed playback; 0 VLC errors) |
| Live paced reader with 10.6 | **Passed live** (Big Buck Bunny 0 stalls on both providers) |
| Live SHA-256 integrity of HD-Test files with 10.6 (`live-drive-check.mjs`): 61 checks, 25 SHA-256 checks exact, Dropbox chunks admitted only with revision proof, Google 0 cache files | **Passed live** (59/61; the 2 failures are the known missing Dropbox `hd-empty.bin` test file) |
| Live `stream-bench.mjs` (open time, first byte) with 10.6 | **Not executed** in this batch |

## Batch 10.7 shared Google buffers and tail prefetch (2026-11-29)

| Check | Result |
| --- | --- |
| Sharing rules: key per generation/account/file/size/modified time, re-check on open, join window, count cap, last-handle drop, idle sweep, logout/disconnect/unmount/credential-loss clearing | **Passed with mocks only** (SharedGoogleBuffersTest 5) |
| Tail prefetch: types from listing, size floor, once per open, caps, rate limits, setting, cancel on close, read tail kept for the cache | **Passed with mocks only** (TailPrefetchTest 3, StreamBufferTest +4, ChunkCacheTest +1) |
| Settings route (optional `tailPrefetch`), desktop setting + migration of saved settings | **Passed with mocks only** (VfsContentApiTest, desktop 309) |
| Real WinFsp mount, fixture provider: fixture, agent-mount, content, app-compat, key-protection (real DPAPI), reliability, stream bench, VLC real-frame | **Passed with fixture only** (see progress.md for the final run) |
| Live VLC real-frame start/seek, both providers, 3 videos (numbers in performance.md) | **Passed live** (final build; Dropbox re-checked in a second round) |
| Live paced reader, final build | **Passed live** in the re-check (0 stalls); first Dropbox round 19 stalls / 33 s, not reproduced (line slowdown) |
| Sign-out during live reads (unplanned) | **Observed live, no logs:** drive unmounted, reads failed cleanly, agent kept running |

## Batch 11 security hardening (2026-11-29)

| Check | Evidence | Result |
| --- | --- | --- |
| Backend tests (`mvnw verify`, Testcontainers PostgreSQL) incl. new `AuditEventsTest` | mock | **230 passed** |
| Agent tests (`mvnw test`; `verify` blocked by the running app's jar lock, agent code unchanged in Batch 11) | mock | **159 passed** |
| Desktop typecheck, lint, vitest; `npm run build` with the dev app closed (production CSP present in `out/renderer/index.html`) | mock / build | **310 passed**, build OK |
| Native VFS with `/GS /sdl /guard:cf /CETCOMPAT` (`build.cmd`, `dumpbin /headers /loadconfig`) | build | **43 tests passed**; CFG on (53 functions), CET compatible, ASLR/high-entropy/NX on |
| Real mount, fixture provider, hardened VFS: fixture 24/24, agent 13/13, content 44/44, app-compat 22/22, key-protection 11/11 (real DPAPI), reliability 21/21, stream bench 19/19, paced reader 2/2 (0 stalls), VLC 4/4 | fixture | **Passed** |
| Live SHA-256 of HD-Test through H: (`live-drive-check.mjs`) | live | **62/62** after `hd-empty.bin` was added to Dropbox (via the Dropbox desktop app: the website refuses empty files); zero-byte read verified on both providers. Earlier run 59/61 (file missing). |
| live-drive-check VLC false failure: VLC's late-data warning "main input error: ES_OUT_SET_(GROUP_)PCR is called too late" was matched as an error (exit code 0, playback fine) | live | Check fixed narrowly (only that warning ignored; other input/open/access errors and non-zero exits still fail) |
| PERF-1 (observation): seeking 25 s into the 7 MB Google WAV took 2.3–28 s across runs (Dropbox steady 2.2–2.6 s) | live | Documented, not investigated in Batch 11 |
| E1a: sign-out during a 64 MiB Google read | live | **Passed**: read failed at once (no hang), H: removed 1.6 s later, agent alive, no orphan; audit `SIGN_OUT` + `SIGN_IN` with correlation ids |
| E1b: Disconnect (Dropbox) during a read | live | **Passed**: read cancelled (`ECANCELED` after 546 ms), H: removed, agent alive, Dropbox cache purged (49 → 0 chunk files); audit `ACCOUNT_DISCONNECTED` (session, account, provider) + `ACCOUNT_CONNECTED` on reconnect |
| E2: network loss (Ethernet disabled ~60 s) during a Google read, then restore | live | **Passed**: read failed after 2.3 s, drive stayed mounted, reads recovered by themselves; the whole 64 MiB file then matched its SHA-256 through the drive |
| E3a: Task Manager kill of `hyperdrive-vfs.exe` | live | **Passed**: H: removed, capability revoked, agent alive, no orphan; card "The virtual drive program stopped unexpectedly"; Mount recovers |
| E3b: Task Manager kill of the agent with the drive mounted | live | **Passed**: VFS exited (WinHTTP 12029), H: removed, desktop started a new agent, no orphan |
| E3c: Task Manager (Details) kill of Electron with the drive mounted | live | **Passed**: agent and VFS exited by themselves, H: removed, no orphans. (A first attempt was a normal close without a mount: also clean.) |
| E4: Notepad, Photos (JPG/PNG), Acrobat (PDF), Media Player (MP4/WAV), Explorer preview pane, save refused, both providers | live (user-run) | **Passed** (reported by the user) |
| E5: > 4 GiB file on a real provider (`make-large-file.mjs` 4.5 GiB position-encoded file; `large-file-check.mjs`) | live | **Not executed: skipped by the owner** (the uploaded file was not placed in the test folder; Dropbox free plan can't hold it). > 4 GiB reads are covered with the fixture provider only (reliability-check, 5 GiB) |
| UX-L1 (found during E3): the drive card kept showing the last read issue after everything recovered | live observation; fix mock-tested | **Fixed** (shown only while current); live re-check after the app runs the new agent: **Not executed** |
