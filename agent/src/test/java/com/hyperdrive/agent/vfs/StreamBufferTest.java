package com.hyperdrive.agent.vfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.ChunkCache;
import com.hyperdrive.agent.read.ReadException;
import com.hyperdrive.agent.read.ReadService;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Batch 10.5: the memory-only read buffer and bounded read-ahead (ADR 0006), with a fake fetcher. */
class StreamBufferTest {

    static final int KiB = 1024;
    static final int MiB = 1024 * KiB;
    static final int UNIT = 512 * KiB;

    static byte gen(long p) {
        return (byte) ((p * 2654435761L) >>> 13);
    }

    static byte[] expected(long offset, int length) {
        byte[] b = new byte[length];
        for (int i = 0; i < length; i++) {
            b[i] = gen(offset + i);
        }
        return b;
    }

    /** Fake read path: records every fetch, optional latency/gate/failure. */
    static final class Fake implements StreamBuffer.Fetcher {
        final long size;
        final List<long[]> fetches = new CopyOnWriteArrayList<>();
        final AtomicInteger inFlight = new AtomicInteger();
        final AtomicInteger maxInFlight = new AtomicInteger();
        volatile long latencyMs;
        volatile CountDownLatch gate;
        volatile ReadException failAll;
        volatile ReadException failAhead; // fails fetches whose token isn't a foreground one
        final List<CancelToken> foreground = new CopyOnWriteArrayList<>();

        Fake(long size) {
            this.size = size;
        }

        @Override
        public ReadService.ReadResult fetch(long offset, int length, CancelToken cancel) throws ReadException {
            assertThat(length).isBetween(1, ReadService.MAX_READ_BYTES);
            assertThat(offset + length).as("never past EOF").isLessThanOrEqualTo(size);
            fetches.add(new long[] {offset, length});
            int now = inFlight.incrementAndGet();
            maxInFlight.accumulateAndGet(now, Math::max);
            try {
                if (latencyMs > 0) {
                    Thread.sleep(latencyMs);
                }
                CountDownLatch g = gate;
                while (g != null && !g.await(5, TimeUnit.MILLISECONDS)) {
                    if (cancel.isCancelled()) {
                        throw new ReadException("cancelled", 409);
                    }
                }
                if (cancel.isCancelled()) {
                    throw new ReadException("cancelled", 409);
                }
                if (failAll != null) {
                    throw failAll;
                }
                if (failAhead != null && !foreground.contains(cancel)) {
                    throw failAhead;
                }
                return new ReadService.ReadResult(expected(offset, length), length, offset, offset + length == size, false,
                        null, ChunkCache.Outcome.BYPASS, "provider_not_version_bound", null, length, 0);
            } catch (InterruptedException e) {
                throw new ReadException("cancelled", 409);
            } finally {
                inFlight.decrementAndGet();
            }
        }

        long fetchedBytes() {
            return fetches.stream().mapToLong(f -> f[1]).sum();
        }
    }

    private final StreamPool pool = new StreamPool(Clock.systemUTC());
    private final UUID account = UUID.randomUUID();
    private final ExecutorService threads = Executors.newCachedThreadPool();

    @AfterEach
    void tearDown() {
        pool.shutdown();
        threads.shutdownNow();
    }

    private StreamBuffer.Served read(StreamBuffer b, Fake f, long offset, int length) throws ReadException {
        CancelToken t = new CancelToken();
        f.foreground.add(t);
        return b.read(offset, length, t);
    }

    private void waitIdle(Fake f) throws Exception {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while ((f.inFlight.get() > 0 || pool.aheadInFlight.get() > 0) && System.nanoTime() < until) {
            Thread.sleep(5);
        }
    }

    @Test
    void sequentialAndRandomReadsAreByteExactIncludingEofAndBlockBoundaries() throws Exception {
        long size = 9L * MiB + 12_345;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        for (long off = 0; off < size; off += 64 * KiB) { // sequential, 64 KiB like the cache manager
            StreamBuffer.Served s = read(b, f, off, 64 * KiB);
            int want = (int) Math.min(64 * KiB, size - off);
            assertThat(s.length()).isEqualTo(want);
            assertThat(s.data()).isEqualTo(expected(off, want));
            assertThat(s.eof()).isEqualTo(off + want == size);
        }
        Random r = new Random(7);
        for (int i = 0; i < 200; i++) { // random, including reads spanning several blocks
            long off = (long) (r.nextDouble() * size);
            int len = 1 + r.nextInt(ReadService.MAX_READ_BYTES);
            int want = (int) Math.min(len, size - off);
            assertThat(read(b, f, off, len).data()).as("offset " + off).isEqualTo(expected(off, want));
        }
        assertThat(read(b, f, size, 10).length()).isZero();
        assertThat(read(b, f, size + 5, 10).eof()).isTrue();
        assertThat(read(b, f, size - 3, 100).data()).isEqualTo(expected(size - 3, 3));
    }

    @Test
    void readAheadStartsOnlyAfterASequentialPatternAndRandomAccessNeverTriggersIt() throws Exception {
        long size = 64L * MiB;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        Random r = new Random(1);
        for (int i = 0; i < 30; i++) {
            long off = (long) (r.nextDouble() * (size - 4 * KiB)) / (4 * KiB) * (4 * KiB);
            read(b, f, off, 4 * KiB);
        }
        waitIdle(f);
        assertThat(pool.readAheadRequests.get()).as("random access: no read-ahead").isZero();
        assertThat(f.fetches).allMatch(x -> x[1] <= UNIT); // each random miss fetches just its block

        int before = f.fetches.size();
        read(b, f, 0, 64 * KiB);
        read(b, f, 64 * KiB, 64 * KiB);
        read(b, f, 128 * KiB, 64 * KiB);
        waitIdle(f);
        assertThat(pool.readAheadRequests.get()).as("sequential: read-ahead").isPositive();
        long window = pool.settings().readAheadBytes();
        assertThat(f.fetches.subList(before, f.fetches.size()).stream().mapToLong(x -> x[0] + x[1]).max().orElse(0))
                .as("read-ahead stays inside its window").isLessThanOrEqualTo(192 * KiB + window + UNIT);
    }

    @Test
    void readAheadNeverFetchesPastEofAndNeverDownloadsTheWholeFile() throws Exception {
        long size = 3L * MiB + 777;
        Fake f = new Fake(size); // the fake asserts offset+length <= size on every fetch
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        for (long off = 0; off < size; off += 128 * KiB) {
            read(b, f, off, 128 * KiB);
        }
        waitIdle(f);
        assertThat(f.fetchedBytes()).isEqualTo(size); // every byte once; nothing beyond the file

        long big = 1024L * MiB;
        Fake g = new Fake(big);
        StreamBuffer c = new StreamBuffer(pool, account, big, UNIT, g);
        for (long off = 0; off < 2 * MiB; off += 64 * KiB) {
            read(c, g, off, 64 * KiB);
        }
        waitIdle(g);
        assertThat(g.fetchedBytes()).as("bounded by the window, not the 1 GiB file")
                .isLessThanOrEqualTo(2L * MiB + pool.settings().readAheadBytes() + 2L * UNIT);
    }

    @Test
    void memoryStaysWithinPerHandleAndGlobalLimitsAndIsReleasedOnClose() throws Exception {
        pool.settings(StreamingSettings.validated(true, 8L * MiB, 32L * MiB, 4L * MiB));
        List<StreamBuffer> buffers = new ArrayList<>();
        List<Fake> fakes = new ArrayList<>();
        for (int h = 0; h < 6; h++) {
            Fake f = new Fake(256L * MiB);
            fakes.add(f);
            buffers.add(new StreamBuffer(pool, account, 256L * MiB, UNIT, f));
        }
        for (int round = 0; round < 64; round++) {
            for (int h = 0; h < buffers.size(); h++) {
                read(buffers.get(h), fakes.get(h), round * (long) MiB, 512 * KiB);
                assertThat(buffers.get(h).held()).isLessThanOrEqualTo(8L * MiB);
                assertThat(pool.bytesHeld.get()).isLessThanOrEqualTo(32L * MiB);
            }
        }
        for (Fake f : fakes) {
            waitIdle(f);
        }
        assertThat(pool.bytesHeld.get()).isLessThanOrEqualTo(32L * MiB);
        buffers.forEach(StreamBuffer::close);
        assertThat(pool.bytesHeld.get()).as("no leaked reservations").isZero();
    }

    @Test
    void closeDuringReadAheadCancelsItAndALateAnswerIsDiscarded() throws Exception {
        long size = 256L * MiB;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        read(b, f, 0, 64 * KiB);
        read(b, f, 64 * KiB, 64 * KiB);
        f.gate = new CountDownLatch(1); // read-ahead hangs at the "provider"
        read(b, f, 128 * KiB, 64 * KiB);
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (pool.aheadInFlight.get() == 0 && System.nanoTime() < until) {
            Thread.sleep(5);
        }
        assertThat(pool.aheadInFlight.get()).isPositive();
        long t0 = System.nanoTime();
        b.close();
        waitIdle(f);
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0)).isLessThan(3000);
        assertThat(pool.aheadInFlight.get()).isZero();
        assertThat(pool.bytesHeld.get()).isZero();
        f.gate.countDown();
        assertThatThrownBy(() -> read(b, f, 0, 10)).isInstanceOf(ReadException.class);
    }

    @Test
    void aSeekAwayCancelsReadAheadOutsideTheNewWindow() throws Exception {
        long size = 512L * MiB;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        f.latencyMs = 200;
        for (int i = 0; i < 3; i++) {
            read(b, f, i * 64L * KiB, 64 * KiB);
        }
        read(b, f, 400L * MiB, 4 * KiB); // seek far away
        waitIdle(f);
        assertThat(pool.readAheadBytesWasted.get() + pool.readAheadBytesFetched.get()).isPositive();
        // Fetches after the seek are near the new position, not continuing the old stream.
        long[] last = f.fetches.get(f.fetches.size() - 1);
        assertThat(last[0]).isGreaterThanOrEqualTo(399L * MiB);
    }

    @Test
    void aRemoteChangeFailsTheHandleAndNeverServesOldBufferedBytesAgain() throws Exception {
        long size = 8L * MiB;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        assertThat(read(b, f, 0, 1000).data()).isEqualTo(expected(0, 1000));
        f.failAll = new ReadException("file_changed", 409);
        assertThatThrownBy(() -> read(b, f, 6L * MiB, 1000)).extracting(e -> ((ReadException) e).code()).isEqualTo("file_changed");
        f.failAll = null;
        // Even the range that was buffered before the change is refused from now on.
        assertThatThrownBy(() -> read(b, f, 0, 1000)).extracting(e -> ((ReadException) e).code()).isEqualTo("file_changed");
        assertThat(b.held()).isZero();
    }

    @Test
    void rateLimitsAndServerErrorsOnReadAheadBackOffTheAccountWithoutAStorm() throws Exception {
        long size = 256L * MiB;
        Fake f = new Fake(size);
        f.failAhead = new ReadException("rate_limited", 429, Duration.ofSeconds(120));
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        for (int i = 0; i < 40; i++) {
            assertThat(read(b, f, i * 64L * KiB, 64 * KiB).data()).isEqualTo(expected(i * 64L * KiB, 64 * KiB));
        }
        waitIdle(f);
        assertThat(pool.backingOff(account)).as("Retry-After honoured").isTrue();
        long aheadAttempts = f.fetches.size() - 40L / 8; // foreground needed ~1 fetch per 512 KiB block
        assertThat(aheadAttempts).as("one failed read-ahead round, then silence").isLessThanOrEqualTo(StreamPool.MAX_AHEAD_PER_HANDLE + 2);
        assertThat(pool.readAheadBackoffs.get()).isPositive();
        // Server errors back off too; another account is unaffected.
        UUID other = UUID.randomUUID();
        assertThat(pool.backingOff(other)).isFalse();
        pool.backOff(other, StreamPool.SERVER_ERROR_BACKOFF, null);
        assertThat(pool.backingOff(other)).isTrue();
    }

    @Test
    void concurrentReadersOfOneBufferAndOfDifferentBuffersStayExactAndBounded() throws Exception {
        long size = 32L * MiB;
        Fake f = new Fake(size);
        f.latencyMs = 5;
        StreamBuffer shared = new StreamBuffer(pool, account, size, UNIT, f);
        List<Future<Boolean>> results = new ArrayList<>();
        for (int t = 0; t < 8; t++) {
            int seed = t;
            results.add(threads.submit(() -> {
                Random r = new Random(seed);
                for (int i = 0; i < 40; i++) {
                    long off = (long) (r.nextDouble() * size);
                    int len = 1 + r.nextInt(300 * KiB);
                    int want = (int) Math.min(len, size - off);
                    if (!java.util.Arrays.equals(read(shared, f, off, len).data(), expected(off, want))) {
                        return false;
                    }
                }
                return true;
            }));
        }
        for (Future<Boolean> r : results) {
            assertThat(r.get(60, TimeUnit.SECONDS)).isTrue();
        }
        waitIdle(f);
        assertThat(pool.aheadInFlight.get()).isZero();
        assertThat(f.maxInFlight.get()).isLessThanOrEqualTo(8 + StreamPool.MAX_AHEAD_GLOBAL);
        shared.close();
        assertThat(pool.bytesHeld.get()).isZero();
    }

    @Test
    void countersSeparateRequestedBufferedFetchedAndWastedBytes() throws Exception {
        long size = 64L * MiB;
        Fake f = new Fake(size);
        StreamBuffer b = new StreamBuffer(pool, account, size, UNIT, f);
        for (int i = 0; i < 16; i++) {
            read(b, f, i * 64L * KiB, 64 * KiB); // 1 MiB sequential
        }
        waitIdle(f);
        read(b, f, 0, 64 * KiB); // served from memory
        assertThat(pool.bytesRequested.get()).isEqualTo(17L * 64 * KiB);
        assertThat(pool.bytesFromBuffer.get()).isGreaterThanOrEqualTo(64L * KiB);
        assertThat(pool.readAheadBytesFetched.get()).isPositive();
        b.close(); // read-ahead nobody used is counted as wasted
        assertThat(pool.readAheadBytesWasted.get()).isPositive();
        assertThat(pool.readAheadBytesWasted.get()).isLessThanOrEqualTo(pool.readAheadBytesFetched.get());
    }

    @Test
    void settingsAreValidatedWithinBounds() throws Exception {
        assertThat(StreamingSettings.validated(true, 64L * MiB, 256L * MiB, 16L * MiB)).isEqualTo(StreamingSettings.DEFAULTS);
        assertThat(StreamingSettings.validated(false, 8L * MiB, 32L * MiB, 0).enabled()).isFalse();
        for (long[] bad : new long[][] {{4L * MiB, 256L * MiB, 0}, {512L * MiB, 1024L * MiB, 0}, {64L * MiB, 2048L * MiB, 0},
                {64L * MiB, 32L * MiB, 0}, {64L * MiB, 256L * MiB, 128L * MiB}, {16L * MiB, 256L * MiB, 16L * MiB},
                {64L * MiB, 256L * MiB, -1}}) {
            assertThatThrownBy(() -> StreamingSettings.validated(true, bad[0], bad[1], bad[2])).isInstanceOf(ReadException.class);
        }
        AtomicReference<String> unused = new AtomicReference<>();
        assertThat(unused.get()).isNull();
    }
}
