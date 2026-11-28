package com.hyperdrive.agent.vfs;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.ReadException;
import com.hyperdrive.agent.read.ReadService;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Memory-only read buffer of ONE open read handle (Batch 10.5, ADR 0006).
 *
 * <ul>
 *   <li>The file is divided into fixed, aligned blocks ({@code unit}). A read is served from blocks
 *       already in memory; missing blocks are fetched through the handle's existing validated read
 *       path (credentials, version checks, Batch 7 cache rules), at most 4 MiB per request.</li>
 *   <li>After a sequential pattern (two reads in a row continuing where the last ended), blocks up to
 *       {@code readAheadBytes} ahead are fetched in the background, with bounded concurrency. Random
 *       access never triggers read-ahead; a seek away cancels read-ahead outside the new window.</li>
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
    }

    record Served(byte[] data, int length, boolean eof, long providerBytes, long cacheBytes, long bufferBytes) {
    }

    static final int MAX_FETCH = ReadService.MAX_READ_BYTES;
    /** A read counts as continuing the stream if it starts at most this far before/after the last end. */
    static final long SEQ_BACK = 256 * 1024;
    static final long SEQ_GAP = 2 * 1024 * 1024;
    static final int SEQ_STREAK = 2;

    private static final class Block {
        final long index;
        final long start;
        final int length;
        final boolean ahead;
        final CompletableFuture<Void> done = new CompletableFuture<>();
        CancelToken cancel;
        byte[] array;
        int arrayOffset;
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
    private final TreeMap<Long, Block> blocks = new TreeMap<>();
    private long held;
    private long lastEnd = -1;
    private int streak;
    private int aheadGroups;
    private long useClock;
    private boolean closed;
    private ReadException broken;

    StreamBuffer(StreamPool pool, UUID account, long size, int unit, Fetcher fetcher) {
        this.pool = pool;
        this.account = account;
        this.size = size;
        this.unit = unit;
        this.fetcher = fetcher;
    }

    Served read(long offset, int length, CancelToken cancel) throws ReadException {
        if (offset >= size) {
            return new Served(new byte[0], 0, true, 0, 0, 0);
        }
        long end = Math.min(offset + length, size);
        int want = (int) (end - offset);
        pool.bytesRequested.addAndGet(want);
        List<Block> mine = new ArrayList<>();
        List<Block> created = new ArrayList<>();
        boolean sequential;
        boolean unbuffered = false;
        synchronized (this) {
            if (closed) {
                throw new ReadException("cancelled", 409);
            }
            if (broken != null) {
                throw broken;
            }
            sequential = notePattern(offset, end);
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
            }
        }
        if (unbuffered) {
            // Over the memory limits: serve this read exactly as without a buffer.
            pool.unbufferedFallbacks.incrementAndGet();
            ReadService.ReadResult r = fetcher.fetch(offset, want, cancel);
            return new Served(r.data(), r.length(), offset + r.length() == size, r.providerBytes(), r.cacheBytes(), 0);
        }
        try {
            List<List<Block>> groups = groups(created);
            List<Future<?>> parallel = new ArrayList<>();
            for (int g = 1; g < groups.size(); g++) {
                List<Block> group = groups.get(g);
                try {
                    parallel.add(pool.foregroundExecutor.submit(() -> fetchGroup(group, cancel, false)));
                } catch (RejectedExecutionException e) {
                    fetchGroup(group, cancel, false);
                }
            }
            if (!groups.isEmpty()) {
                fetchGroup(groups.get(0), cancel, false);
            }
            if (sequential) {
                scheduleReadAhead(end);
            }
            byte[] out = new byte[want];
            long provider = 0;
            long cache = 0;
            long fromBuffer = 0;
            for (Block b : mine) {
                await(b, cancel);
                long from = Math.max(offset, b.start);
                long to = Math.min(end, b.start + b.length);
                int n = (int) (to - from);
                synchronized (this) {
                    if (closed) {
                        throw new ReadException("cancelled", 409);
                    }
                    if (broken != null) {
                        throw broken;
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
            for (Future<?> f : parallel) {
                f.cancel(false);
            }
            pool.bytesFromBuffer.addAndGet(fromBuffer);
            return new Served(out, want, end == size, provider, cache, fromBuffer);
        } finally {
            synchronized (this) {
                for (Block b : mine) {
                    b.pins--;
                }
                trimToLimit();
            }
        }
    }

    private void fromBufferMiss(Block b) {
        if (b.failure != null) {
            drop(b, false);
        }
    }

    /** Sequential detection; on a seek away, read-ahead outside the new position is cancelled. */
    private boolean notePattern(long offset, long end) {
        boolean continues = lastEnd >= 0 && offset >= lastEnd - SEQ_BACK && offset <= lastEnd + SEQ_GAP;
        if (continues) {
            streak++;
            lastEnd = Math.max(lastEnd, end);
        } else {
            streak = 0;
            if (lastEnd >= 0) {
                cancelAheadOutside(offset);
            }
            lastEnd = end;
        }
        return streak >= SEQ_STREAK;
    }

    private void cancelAheadOutside(long offset) {
        long windowEnd = offset + pool.settings().readAheadBytes() + unit;
        for (Block b : new ArrayList<>(blocks.values())) {
            if (b.ahead && !b.ready && b.cancel != null && (b.start + b.length <= offset || b.start >= windowEnd)) {
                b.cancel.cancel();
            }
        }
    }

    private void scheduleReadAhead(long from) {
        long window = pool.settings().readAheadBytes();
        if (window <= 0 || pool.backingOff(account)) {
            return;
        }
        List<List<Block>> toFetch = new ArrayList<>();
        synchronized (this) {
            if (closed || broken != null) {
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
                while (i <= lastIndex && !blocks.containsKey(i) && bytes + unitLength(i) <= MAX_FETCH) {
                    Block b = newBlock(i, true);
                    if (b == null) {
                        break;
                    }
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
                        b.done.complete(null);
                    }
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
        try {
            if (cancel.isCancelled()) {
                // Cancelled while queued (seek away, close): no provider request at all.
                throw new ReadException("cancelled", 409);
            }
            ReadService.ReadResult r = fetcher.fetch(offset, length, cancel);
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
                    }
                    group.get(0).providerBytes = r.providerBytes();
                    group.get(0).cacheBytes = r.cacheBytes();
                }
            }
            if (ahead) {
                pool.readAheadBytesFetched.addAndGet(length);
                pool.readAheadRequests.incrementAndGet();
            }
        } catch (ReadException e) {
            synchronized (this) {
                for (Block b : group) {
                    b.failure = e;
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
            for (Block b : group) {
                b.done.complete(null);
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

    private void await(Block b, CancelToken cancel) throws ReadException {
        while (true) {
            if (cancel.isCancelled()) {
                throw new ReadException("cancelled", 409);
            }
            try {
                b.done.get(100, TimeUnit.MILLISECONDS);
                return;
            } catch (TimeoutException e) {
                // keep waiting, checking cancellation
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ReadException("cancelled", 409);
            } catch (ExecutionException e) {
                return;
            }
        }
    }

    /** Consecutive new blocks become one request each, at most 4 MiB. */
    private static List<List<Block>> groups(List<Block> created) {
        List<List<Block>> out = new ArrayList<>();
        List<Block> current = new ArrayList<>();
        long bytes = 0;
        for (Block b : created) {
            boolean adjacent = !current.isEmpty() && current.get(current.size() - 1).index + 1 == b.index;
            if (!current.isEmpty() && (!adjacent || bytes + b.length > MAX_FETCH)) {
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
        }
        if (zero && b.array != null) {
            Arrays.fill(b.array, b.arrayOffset, Math.min(b.array.length, b.arrayOffset + b.length), (byte) 0);
        }
        b.array = null;
    }

    private void dropAll() {
        for (Block b : new ArrayList<>(blocks.values())) {
            if (b.cancel != null) {
                b.cancel.cancel();
            }
            drop(b, true);
        }
    }

    /** Close, unmount, logout, disconnect, new mount generation, settings change: everything goes. */
    synchronized void close() {
        if (closed) {
            return;
        }
        closed = true;
        dropAll();
    }

    synchronized long held() {
        return held;
    }

    synchronized Map<String, Long> debugState() {
        return Map.of("blocks", (long) blocks.size(), "held", held, "aheadGroups", (long) aheadGroups, "streak", (long) streak);
    }
}
