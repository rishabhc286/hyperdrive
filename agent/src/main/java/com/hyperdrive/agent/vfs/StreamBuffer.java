package com.hyperdrive.agent.vfs;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.ReadException;
import com.hyperdrive.agent.read.ReadProgress;
import com.hyperdrive.agent.read.ReadService;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Memory-only read buffer of ONE open read handle (Batch 10.5, ADR 0006).
 *
 * <ul>
 *   <li>The file is divided into fixed, aligned blocks ({@code unit}). A read is served from blocks
 *       already in memory; missing blocks are fetched through the handle's existing validated read
 *       path (credentials, version checks, Batch 7 cache rules), at most 4 MiB per request.</li>
 *   <li>Batch 10.6, read-ahead starts early and grows: a run that starts at offset 0 (a file read from
 *       its beginning) or that continues once (a read starting where the last ended) fetches ahead at
 *       once, with a small window ({@link #INITIAL_AHEAD}) that grows with the bytes the run has
 *       actually consumed ({@link #AHEAD_GROWTH} x) up to the configured {@code readAheadBytes}. An
 *       isolated read elsewhere fetches nothing ahead; a seek away resets the window and cancels
 *       read-ahead outside the new one. While the window is small it is split into two requests so
 *       they run in parallel (within the unchanged 2 / 3 / 4 limits).</li>
 *   <li>Batch 10.6, early answers: every fetch runs on a pool thread and reports validated bytes as
 *       they arrive ({@link ReadProgress}); a read whose bytes have arrived is answered right away while
 *       the rest of the block keeps downloading. All-or-nothing towards the VFS is unchanged: a read
 *       returns its complete range or fails.</li>
 *   <li>Never past EOF, never more than the per-handle and global byte limits; LRU eviction of blocks
 *       nobody is reading. A block holds bytes of this handle's fixed version context only.</li>
 *   <li>Plaintext stays in the Java heap; it is dropped (and best-effort zeroed) on close. Java gives
 *       no guarantee of memory zeroization (copies may exist until garbage collection).</li>
 * </ul>
 */
final class StreamBuffer {

    /** Fetches {@code [offset, offset+length)} (length ≤ 4 MiB) through the handle's read path. */
    @FunctionalInterface
    interface Fetcher {
        ReadService.ReadResult fetch(long offset, int length, CancelToken cancel) throws ReadException;

        /** Batch 10.6: same fetch, reporting validated bytes as they arrive (default: nothing early). */
        default ReadService.ReadResult fetch(long offset, int length, CancelToken cancel, ReadProgress progress)
                throws ReadException {
            return fetch(offset, length, cancel);
        }
    }

    /** Provider/cache bytes of a fetch whose creating read was answered before the fetch finished. */
    @FunctionalInterface
    interface LateBytes {
        void add(long providerBytes, long cacheBytes);
    }

    /** {@code earlyBytes}: bytes answered from a block that was still downloading. */
    record Served(byte[] data, int length, boolean eof, long providerBytes, long cacheBytes, long bufferBytes,
            long earlyBytes) {
        Served(byte[] data, int length, boolean eof, long providerBytes, long cacheBytes, long bufferBytes) {
            this(data, length, eof, providerBytes, cacheBytes, bufferBytes, 0);
        }
    }

    static final int MAX_FETCH = ReadService.MAX_READ_BYTES;
    /** A read counts as continuing the stream if it starts at most this far before/after the last end. */
    static final long SEQ_BACK = 256 * 1024;
    static final long SEQ_GAP = 2 * 1024 * 1024;
    /** Batch 10.6: first read-ahead window of a run, and how fast it grows with consumed bytes. */
    static final long INITIAL_AHEAD = 1024 * 1024;
    /** A continuation at most this far past the last end counts as tight (starts read-ahead at once). */
    static final long SEQ_TIGHT = 256 * 1024;
    static final int AHEAD_GROWTH = 2;
    /** Read-ahead waits while the block being read has more than this left to arrive. */
    static final long AHEAD_DEFER_BYTES = 2L * 1024 * 1024;
    /** Batch 10.6: a foreground fetch refused as too busy is retried for at most this long. */
    static final long BUSY_RETRY_MS = 2000;
    static final long BUSY_RETRY_STEP_MS = 25;

    private static final class Block {
        final long index;
        final long start;
        final int length;
        final boolean ahead;
        /** Batch 10.7: the cursor whose read-ahead created this block (null for foreground blocks). */
        Cursor owner;
        /** Batch 10.7: fetched by tail prefetch (counted separately). */
        boolean tail;
        CancelToken cancel;
        byte[] array;
        int arrayOffset;
        /** Batch 10.6: validated bytes that already arrived while the fetch runs (array not owned). */
        byte[] partial;
        int partialOffset;
        int filled;
        boolean finished;
        /** The creating read answered from {@code partial}: the fetch reports its bytes late. */
        boolean lateAttribution;
        ReadException failure;
        long providerBytes;
        long cacheBytes;
        boolean ready;
        boolean used;
        boolean released;
        int pins;
        long lastUse;

        Block(long index, long start, int length, boolean ahead) {
            this.index = index;
            this.start = start;
            this.length = length;
            this.ahead = ahead;
        }
    }

    private final StreamPool pool;
    private final UUID account;
    private final long size;
    private final int unit;
    private final Fetcher fetcher;
    private final LateBytes late;
    private final TreeMap<Long, Block> blocks = new TreeMap<>();
    private long held;
    /**
     * Batch 10.7: one reader's sequential state. Each open handle has its own, also when several
     * handles share this buffer (a seek by one never cancels another's read-ahead).
     */
    static final class Cursor {
        long lastEnd = -1;
        long runStart = -1;
        long runBytes;
        int tight;
        int streak;
    }

    /** The cursor of a buffer used by one handle only (and of direct calls in tests). */
    private final Cursor own = new Cursor();
    private int aheadGroups;
    private long useClock;
    private boolean closed;
    private ReadException broken;

    StreamBuffer(StreamPool pool, UUID account, long size, int unit, Fetcher fetcher) {
        this(pool, account, size, unit, fetcher, (p, c) -> { });
    }

    StreamBuffer(StreamPool pool, UUID account, long size, int unit, Fetcher fetcher, LateBytes late) {
        this(pool, account, size, unit, 0, fetcher, late);
    }

    /**
     * Batch 25: {@code align} (0 = none) is the encrypted cache's chunk size for files that can be cached.
     * Requests never cross an aligned boundary; a fetch that starts on a boundary covers the whole chunk
     * (so it can be cached); a fetch that starts inside a chunk begins where the application reads and
     * covers at most {@link #DEEP_EXTRA} past the read (so a seek doesn't wait for the chunk's head).
     */
    StreamBuffer(StreamPool pool, UUID account, long size, int unit, long align, Fetcher fetcher, LateBytes late) {
        if (align < 0 || (align > 0 && (align % unit != 0 || align > MAX_FETCH))) {
            throw new IllegalArgumentException("align");
        }
        this.pool = pool;
        this.account = account;
        this.size = size;
        this.unit = unit;
        this.align = align;
        this.fetcher = fetcher;
        this.late = late;
    }

    /** Batch 25: a foreground fetch that starts inside a chunk covers at most this much past the read. */
    static final long DEEP_EXTRA = 1024 * 1024;
    private final long align;

    /** End (exclusive) of the aligned chunk containing {@code offset}, capped at the file size. */
    private long chunkEnd(long offset) {
        return Math.min(size, (offset / align + 1) * align);
    }

    Served read(long offset, int length, CancelToken cancel) throws ReadException {
        return read(own, offset, length, cancel);
    }

    /** Batch 10.7: a read by the handle owning {@code cursor} (shared buffers: one cursor per handle). */
    Served read(Cursor cursor, long offset, int length, CancelToken cancel) throws ReadException {
        if (offset >= size) {
            return new Served(new byte[0], 0, true, 0, 0, 0);
        }
        long end = Math.min(offset + length, size);
        int want = (int) (end - offset);
        pool.bytesRequested.addAndGet(want);
        List<Block> mine = new ArrayList<>();
        List<Block> created = new ArrayList<>();
        long window;
        boolean unbuffered = false;
        synchronized (this) {
            if (closed) {
                throw new ReadException("cancelled", 409);
            }
            if (broken != null) {
                throw broken;
            }
            window = notePattern(cursor, offset, end);
            for (long i = offset / unit; i <= (end - 1) / unit; i++) {
                Block b = blocks.get(i);
                if (b == null) {
                    b = newBlock(i, false);
                    if (b == null) {
                        unbuffered = true;
                        break;
                    }
                    created.add(b);
                }
                b.pins++;
                mine.add(b);
            }
            if (unbuffered) {
                for (Block b : mine) {
                    b.pins--;
                }
                for (Block b : created) {
                    drop(b, false);
                }
            } else if (align > 0 && !created.isEmpty()) {
                extendForeground(created, end);
            }
        }
        if (unbuffered) {
            // Over the memory limits: serve this read exactly as without a buffer.
            pool.unbufferedFallbacks.incrementAndGet();
            ReadService.ReadResult r = fetcher.fetch(offset, want, cancel);
            return new Served(r.data(), r.length(), offset + r.length() == size, r.providerBytes(), r.cacheBytes(), 0);
        }
        AtomicBoolean answered = new AtomicBoolean();
        try {
            // Every new group is fetched on a pool thread (Batch 10.6), so this read can be answered from
            // the validated prefix while the rest keeps arriving. Each group has its own token: this read's
            // cancellation (deadline, close) stops it only while the read still waits for it; close,
            // unmount and a remote change stop it through the buffer as before.
            for (List<Block> group : groups(created, align)) {
                CancelToken token = new CancelToken();
                synchronized (this) {
                    for (Block b : group) {
                        b.cancel = token;
                    }
                }
                cancel.onCancel(() -> {
                    if (!answered.get()) {
                        token.cancel();
                    }
                });
                try {
                    pool.foregroundExecutor.submit(() -> fetchGroup(group, token, false));
                } catch (RejectedExecutionException e) {
                    fetchGroup(group, token, false);
                }
            }
            if (window > 0) {
                scheduleReadAhead(cursor, end, window);
            }
            byte[] out = new byte[want];
            long provider = 0;
            long cache = 0;
            long fromBuffer = 0;
            long early = 0;
            for (Block b : mine) {
                long from = Math.max(offset, b.start);
                long to = Math.min(end, b.start + b.length);
                int n = (int) (to - from);
                await(b, (int) (to - b.start), cancel);
                synchronized (this) {
                    if (closed) {
                        throw new ReadException("cancelled", 409);
                    }
                    if (broken != null) {
                        throw broken;
                    }
                    if (!b.ready && b.failure == null && !b.released && b.partial != null && b.filled >= to - b.start) {
                        // Batch 10.6: these bytes already arrived (validated); the block keeps downloading.
                        System.arraycopy(b.partial, b.partialOffset + (int) (from - b.start), out, (int) (from - offset), n);
                        b.used = true;
                        b.lastUse = ++useClock;
                        early += n;
                        if (created.contains(b)) {
                            b.lateAttribution = true;
                        } else {
                            fromBuffer += n;
                        }
                        continue;
                    }
                    if (b.failure != null || !b.ready) {
                        if (b.failure != null && !b.ahead && created.contains(b)) {
                            throw b.failure;
                        }
                        // A read-ahead block that failed (or was cancelled): fetch this part now.
                        fromBufferMiss(b);
                    } else {
                        System.arraycopy(b.array, b.arrayOffset + (int) (from - b.start), out, (int) (from - offset), n);
                        b.used = true;
                        b.lastUse = ++useClock;
                        if (created.contains(b)) {
                            provider += b.providerBytes;
                            cache += b.cacheBytes;
                        } else {
                            fromBuffer += n;
                        }
                        continue;
                    }
                }
                ReadService.ReadResult r = fetcher.fetch(from, n, cancel);
                System.arraycopy(r.data(), 0, out, (int) (from - offset), n);
                provider += r.providerBytes();
                cache += r.cacheBytes();
            }
            answered.set(true);
            pool.bytesFromBuffer.addAndGet(fromBuffer);
            pool.bytesAnsweredEarly.addAndGet(early);
            return new Served(out, want, end == size, provider, cache, fromBuffer, early);
        } finally {
            answered.set(true);
            synchronized (this) {
                for (Block b : mine) {
                    b.pins--;
                }
                trimToLimit();
            }
        }
    }

    /**
     * Batch 25 (aligned buffers only): the last run of new blocks of this read is extended in the same
     * request: to the end of its chunk when the run starts on a chunk boundary (a whole, cacheable chunk),
     * else at most {@link #DEEP_EXTRA} past the read. Stops at a block that is already there or when the
     * memory limits say no. The added blocks are foreground blocks nobody is waiting for yet.
     */
    private void extendForeground(List<Block> created, long readEnd) {
        Block last = created.get(created.size() - 1);
        long runStart = last.start;
        for (int k = created.size() - 2; k >= 0; k--) {
            Block b = created.get(k);
            if (b.index + 1 != created.get(k + 1).index || b.start / align != last.start / align) {
                break;
            }
            runStart = b.start;
        }
        long boundary = chunkEnd(last.start);
        long target = runStart % align == 0 ? boundary : Math.min(boundary, readEnd + DEEP_EXTRA);
        for (long i = last.index + 1; i * unit < target && !blocks.containsKey(i); i++) {
            Block b = newBlock(i, false);
            if (b == null) {
                break;
            }
            created.add(b);
        }
    }

    private void fromBufferMiss(Block b) {
        if (b.failure != null) {
            drop(b, false);
        }
    }

    /**
     * Sequential detection (Batch 10.6): returns the read-ahead window for this read, 0 for none. A run
     * that started at offset 0 or has continued at least once gets {@link #INITIAL_AHEAD} plus
     * {@link #AHEAD_GROWTH} x the bytes it has consumed, capped by the setting. On a seek away the run
     * restarts and read-ahead outside the new position is cancelled.
     */
    private long notePattern(Cursor c, long offset, long end) {
        boolean continues = c.lastEnd >= 0 && offset >= c.lastEnd - SEQ_BACK && offset <= c.lastEnd + SEQ_GAP;
        if (continues) {
            c.streak++;
            if (offset >= c.lastEnd - SEQ_BACK && offset <= c.lastEnd + SEQ_TIGHT) {
                c.tight++;
            }
            // Only new bytes count as consumption (re-reads and skipped gaps don't grow the window).
            c.runBytes += Math.max(0, end - Math.max(offset, c.lastEnd));
            c.lastEnd = Math.max(c.lastEnd, end);
        } else {
            c.streak = 0;
            c.tight = 0;
            if (c.lastEnd >= 0) {
                cancelAheadOutside(c, offset);
            }
            c.runStart = offset;
            c.runBytes = end - offset;
            c.lastEnd = end;
        }
        long max = pool.settings().readAheadBytes();
        // Starts: a file read from its beginning, one tight continuation, or the 10.5 rule (two continuations).
        if (max <= 0 || !(c.runStart == 0 || c.tight >= 1 || c.streak >= 2)) {
            return 0;
        }
        long grown = c.runBytes > (max - INITIAL_AHEAD) / AHEAD_GROWTH ? max : INITIAL_AHEAD + AHEAD_GROWTH * c.runBytes;
        return Math.min(max, grown);
    }

    private void cancelAheadOutside(Cursor c, long offset) {
        long windowEnd = offset + pool.settings().readAheadBytes() + unit;
        for (Block b : new ArrayList<>(blocks.values())) {
            if (b.ahead && b.owner == c && !b.ready && b.cancel != null
                    && (b.start + b.length <= offset || b.start >= windowEnd)) {
                b.cancel.cancel();
            }
        }
    }

    private void scheduleReadAhead(Cursor cursor, long from, long window) {
        if (window <= 0 || pool.backingOff(account)) {
            return;
        }
        // A small window is split in two so both requests run at once; a grown one uses 4 MiB requests.
        // Batch 25, aligned buffers: one request per (rest of a) chunk, so whole chunks can be cached.
        long perRequest = align > 0 ? MAX_FETCH : Math.max(unit, Math.min(MAX_FETCH, window / 2 / unit * unit));
        List<List<Block>> toFetch = new ArrayList<>();
        synchronized (this) {
            if (closed || broken != null) {
                return;
            }
            // Don't split the line with the block the reader is waiting on: start the next request only
            // when the current block has at most AHEAD_DEFER_BYTES left to arrive (about one provider
            // wait at line rate), so its first byte lands about when the current one completes.
            Block current = from > 0 ? blocks.get((from - 1) / unit) : null;
            if (current != null && !current.finished && remainingInRequest(current) > AHEAD_DEFER_BYTES) {
                pool.readAheadDeferrals.incrementAndGet();
                return;
            }
            long limit = Math.min(size, from + window);
            long i = from / unit;
            long lastIndex = (limit - 1) / unit;
            while (i <= lastIndex && aheadGroups < StreamPool.MAX_AHEAD_PER_HANDLE) {
                if (blocks.containsKey(i)) {
                    i++;
                    continue;
                }
                if (!pool.acquireAhead(account)) {
                    break;
                }
                List<Block> group = new ArrayList<>();
                long bytes = 0;
                CancelToken token = new CancelToken();
                // Aligned: the group runs to its chunk's end even past the window (a whole chunk is cacheable).
                long groupLast = align > 0 ? (chunkEnd(i * unit) - 1) / unit : lastIndex;
                while (i <= groupLast && !blocks.containsKey(i) && bytes + unitLength(i) <= perRequest
                        && (align == 0 || group.isEmpty() || (i * unit) % align != 0)) {
                    Block b = newBlock(i, true);
                    if (b == null) {
                        break;
                    }
                    b.owner = cursor;
                    b.cancel = token;
                    group.add(b);
                    bytes += b.length;
                    i++;
                }
                if (group.isEmpty()) {
                    pool.releaseAhead(account);
                    break;
                }
                aheadGroups++;
                toFetch.add(group);
            }
        }
        for (List<Block> group : toFetch) {
            submitAhead(group);
        }
    }

    private void submitAhead(List<Block> group) {
        {
            CancelToken token = group.get(0).cancel;
            try {
                pool.aheadExecutor.submit(() -> {
                    try {
                        fetchGroup(group, token, true);
                    } finally {
                        synchronized (StreamBuffer.this) {
                            aheadGroups--;
                        }
                        pool.releaseAhead(account);
                    }
                });
            } catch (RejectedExecutionException e) {
                synchronized (this) {
                    aheadGroups--;
                    for (Block b : group) {
                        b.failure = new ReadException("cancelled", 409);
                        drop(b, false);
                        b.finished = true;
                    }
                    notifyAll();
                }
                pool.releaseAhead(account);
            }
        }
    }

    private int unitLength(long index) {
        return (int) Math.min(unit, size - index * unit);
    }

    /** One provider request for consecutive blocks; fills them (sharing one array) or fails them. */
    private void fetchGroup(List<Block> group, CancelToken cancel, boolean ahead) {
        long offset = group.get(0).start;
        int length = 0;
        for (Block b : group) {
            length += b.length;
        }
        ReadProgress progress = new ReadProgress() {
            @Override
            public boolean finishForCache() {
                // An application is reading this block (a foreground fetch, or read-ahead/tail it has
                // already read from): let its chunk reach the cache. Unread read-ahead stops at once.
                if (!ahead) {
                    return true;
                }
                synchronized (StreamBuffer.this) {
                    return group.stream().anyMatch(b -> b.used);
                }
            }

            @Override
            public boolean fromOffset() {
                return align > 0;
            }

            @Override
            public void available(byte[] data, int available) {
            synchronized (StreamBuffer.this) {
                if (closed) {
                    return;
                }
                for (Block b : group) {
                    int rel = (int) (b.start - offset);
                    int got = Math.max(0, Math.min(b.length, available - rel));
                    if (!b.ready && !b.released && (b.partial == data || got >= b.filled)) {
                        b.partial = data;
                        b.partialOffset = rel;
                        b.filled = got;
                    }
                }
                StreamBuffer.this.notifyAll();
            }
            }
        };
        boolean lateBytes = false;
        long lateProvider = 0;
        long lateCache = 0;
        try {
            if (cancel.isCancelled()) {
                // Cancelled while queued (seek away, close): no provider request at all.
                throw new ReadException("cancelled", 409);
            }
            ReadService.ReadResult r = fetchRetryingBusy(offset, length, cancel, progress, ahead);
            if (r.length() != length) {
                throw new ReadException("invalid_provider_response", 502);
            }
            synchronized (this) {
                if (closed) {
                    Arrays.fill(r.data(), 0, r.length(), (byte) 0); // late answer after close: discarded
                    for (Block b : group) {
                        b.failure = new ReadException("cancelled", 409);
                    }
                } else {
                    for (Block b : group) {
                        b.array = r.data();
                        b.arrayOffset = (int) (b.start - offset);
                        b.ready = !b.released;
                        b.partial = null;
                    }
                    group.get(0).providerBytes = r.providerBytes();
                    group.get(0).cacheBytes = r.cacheBytes();
                }
                if (group.get(0).lateAttribution) {
                    lateBytes = true;
                    lateProvider = r.providerBytes();
                    lateCache = r.cacheBytes();
                }
            }
            if (ahead) {
                pool.readAheadBytesFetched.addAndGet(length);
                pool.readAheadRequests.incrementAndGet();
                if (group.get(0).tail) {
                    pool.tailPrefetchRequests.incrementAndGet();
                    pool.tailPrefetchBytes.addAndGet(length);
                }
                // Batch 10.7: read-ahead and tail bytes count in the drive's provider/cache byte counters too.
                lateBytes = true;
                lateProvider = r.providerBytes();
                lateCache = r.cacheBytes();
            }
        } catch (ReadException e) {
            synchronized (this) {
                for (Block b : group) {
                    b.failure = e;
                    b.partial = null;
                    drop(b, false);
                }
                if ("file_changed".equals(e.code())) {
                    // The remote file changed: never serve buffered bytes of another version.
                    broken = e;
                    dropAll();
                }
            }
            if (ahead) {
                backOffFor(e);
            }
        } finally {
            synchronized (this) {
                for (Block b : group) {
                    b.finished = true;
                }
                notifyAll();
            }
        }
        if (lateBytes) {
            late.add(lateProvider, lateCache);
        }
    }

    /**
     * A foreground fetch refused as {@code too_busy} (read-ahead of other handles holding the account's
     * provider slots) waits briefly and tries again instead of failing the application's read.
     */
    private ReadService.ReadResult fetchRetryingBusy(long offset, int length, CancelToken cancel, ReadProgress progress,
            boolean ahead) throws ReadException {
        long until = System.nanoTime() + BUSY_RETRY_MS * 1_000_000L;
        while (true) {
            try {
                return fetcher.fetch(offset, length, cancel, progress);
            } catch (ReadException e) {
                if (ahead || !"too_busy".equals(e.code()) || cancel.isCancelled() || System.nanoTime() > until) {
                    throw e;
                }
                pool.foregroundBusyRetries.incrementAndGet();
                try {
                    Thread.sleep(BUSY_RETRY_STEP_MS);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new ReadException("cancelled", 409);
                }
            }
        }
    }

    private void backOffFor(ReadException e) {
        switch (e.code()) {
            case "rate_limited" -> pool.backOff(account, StreamPool.RATE_LIMIT_BACKOFF, e.retryAfter());
            case "unavailable", "backend_unavailable", "provider_error", "timeout" ->
                    pool.backOff(account, StreamPool.SERVER_ERROR_BACKOFF, e.retryAfter());
            case "too_busy" -> pool.backOff(account, StreamPool.BUSY_BACKOFF, null);
            default -> {
                // cancelled, credential or permission problems: no read-ahead back-off needed
            }
        }
    }

    /** Waits until the block is finished or its first {@code need} bytes have arrived. */
    private void await(Block b, int need, CancelToken cancel) throws ReadException {
        synchronized (this) {
            while (!b.finished && !(b.partial != null && b.filled >= need) && !closed) {
                if (cancel.isCancelled()) {
                    throw new ReadException("cancelled", 409);
                }
                try {
                    wait(50);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new ReadException("cancelled", 409);
                }
            }
        }
        if (cancel.isCancelled()) {
            throw new ReadException("cancelled", 409);
        }
    }

    /** Remaining bytes of the request {@code b} belongs to (blocks of one request share its token). */
    private long remainingInRequest(Block b) {
        long left = 0;
        for (Block x : blocks.values()) {
            if (x.cancel == b.cancel && !x.finished) {
                left += x.length - x.filled;
            }
        }
        return b.cancel == null ? b.length - b.filled : left;
    }

    /** Consecutive new blocks become one request each, at most 4 MiB, never across an aligned boundary. */
    private static List<List<Block>> groups(List<Block> created, long align) {
        List<List<Block>> out = new ArrayList<>();
        List<Block> current = new ArrayList<>();
        long bytes = 0;
        for (Block b : created) {
            boolean adjacent = !current.isEmpty() && current.get(current.size() - 1).index + 1 == b.index;
            boolean boundary = align > 0 && b.start % align == 0;
            if (!current.isEmpty() && (!adjacent || boundary || bytes + b.length > MAX_FETCH)) {
                out.add(current);
                current = new ArrayList<>();
                bytes = 0;
            }
            current.add(b);
            bytes += b.length;
        }
        if (!current.isEmpty()) {
            out.add(current);
        }
        return out;
    }

    /** A new block with its bytes reserved (per handle and globally), evicting LRU blocks if needed. */
    private Block newBlock(long index, boolean ahead) {
        int length = unitLength(index);
        long perHandle = pool.settings().bufferBytesPerHandle();
        if (held + length > perHandle) {
            evictLru(held + length - perHandle);
        }
        if (held + length > perHandle) {
            return null;
        }
        if (!pool.reserve(length)) {
            evictLru(length);
            if (!pool.reserve(length)) {
                return null;
            }
        }
        held += length;
        Block b = new Block(index, index * unit, length, ahead);
        b.lastUse = ++useClock;
        blocks.put(index, b);
        return b;
    }

    private void evictLru(long bytes) {
        long freed = 0;
        while (freed < bytes) {
            Block victim = null;
            for (Block b : blocks.values()) {
                if (b.ready && b.pins == 0 && (victim == null || b.lastUse < victim.lastUse)) {
                    victim = b;
                }
            }
            if (victim == null) {
                return;
            }
            freed += victim.length;
            drop(victim, true);
        }
    }

    private void trimToLimit() {
        long perHandle = pool.settings().bufferBytesPerHandle();
        if (held > perHandle) {
            evictLru(held - perHandle);
        }
    }

    private void drop(Block b, boolean zero) {
        if (b.released) {
            return;
        }
        b.released = true;
        b.ready = false;
        blocks.remove(b.index, b);
        held -= b.length;
        pool.release(b.length);
        if (b.ahead && !b.used) {
            pool.readAheadBytesWasted.addAndGet(b.length);
            if (b.tail && b.ready) {
                pool.tailPrefetchBytesWasted.addAndGet(b.length);
            }
        }
        if (zero && b.array != null) {
            Arrays.fill(b.array, b.arrayOffset, Math.min(b.array.length, b.arrayOffset + b.length), (byte) 0);
        }
        b.array = null;
        b.partial = null; // never zeroed here: it may be a shared chunk fetch other readers still copy from
    }

    private void dropAll() {
        for (Block b : new ArrayList<>(blocks.values())) {
            if (b.cancel != null) {
                b.cancel.cancel();
            }
            drop(b, true);
        }
    }

    /**
     * Batch 10.7 tail prefetch: fetches the last {@code maxBlocks} blocks (index-at-end videos) ahead,
     * once, as read-ahead owned by {@code cursor} (cancelled when that handle closes). Within the
     * read-ahead limits; nothing if those blocks are already there, the account backs off or no slot.
     */
    boolean prefetchTail(Cursor cursor, int maxBlocks) {
        List<Block> group = new ArrayList<>();
        synchronized (this) {
            if (closed || broken != null || pool.backingOff(account) || aheadGroups >= StreamPool.MAX_AHEAD_PER_HANDLE) {
                return false;
            }
            long last = (size - 1) / unit;
            long first = Math.max(0, last - maxBlocks + 1);
            boolean missing = false;
            for (long i = first; i <= last; i++) {
                missing |= !blocks.containsKey(i);
            }
            if (!missing || !pool.acquireAhead(account)) {
                return false;
            }
            CancelToken token = new CancelToken();
            for (long i = first; i <= last; i++) {
                if (blocks.containsKey(i)) {
                    if (!group.isEmpty()) {
                        break; // one contiguous request only
                    }
                    continue;
                }
                Block b = newBlock(i, true);
                if (b == null) {
                    break;
                }
                b.owner = cursor;
                b.tail = true;
                b.cancel = token;
                group.add(b);
            }
            if (group.isEmpty()) {
                pool.releaseAhead(account);
                return false;
            }
            aheadGroups++;
        }
        submitAhead(group);
        return true;
    }

    /** Batch 10.7: a handle leaves a shared buffer: read-ahead it started (incl. tail) is cancelled. */
    synchronized void cancelAheadOf(Cursor cursor) {
        for (Block b : new ArrayList<>(blocks.values())) {
            if (b.ahead && b.owner == cursor && !b.ready && b.cancel != null) {
                b.cancel.cancel();
            }
        }
    }

    /** Close, unmount, logout, disconnect, new mount generation, settings change: everything goes. */
    synchronized void close() {
        if (closed) {
            return;
        }
        closed = true;
        dropAll();
        notifyAll();
    }

    synchronized long held() {
        return held;
    }

    synchronized Map<String, Long> debugState() {
        return Map.of("blocks", (long) blocks.size(), "held", held, "aheadGroups", (long) aheadGroups, "streak", (long) own.streak);
    }
}
