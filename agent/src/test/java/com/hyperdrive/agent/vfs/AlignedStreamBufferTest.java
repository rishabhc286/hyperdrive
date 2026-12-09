package com.hyperdrive.agent.vfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.ReadException;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Batch 25 (ADR 0015): buffers of cacheable files align their requests to the 4 MiB cache chunks. A
 * read inside a chunk is fetched from where it reads (a seek never waits for the chunk's head); a read
 * at a chunk start fetches the whole chunk (cacheable); no request crosses a chunk boundary.
 */
class AlignedStreamBufferTest {

    static final int KiB = 1024;
    static final int MiB = 1024 * KiB;
    static final int UNIT = 512 * KiB;
    static final int ALIGN = 4 * MiB;

    private final StreamPool pool = new StreamPool(Clock.systemUTC());
    private final UUID account = UUID.randomUUID();

    @AfterEach
    void tearDown() {
        pool.shutdown();
    }

    private StreamBuffer buffer(StreamBufferTest.Fake f, long size) {
        return new StreamBuffer(pool, account, size, UNIT, ALIGN, f, (p, c) -> { });
    }

    private static byte[] read(StreamBuffer b, long offset, int length) throws ReadException {
        return b.read(offset, length, new CancelToken()).data();
    }

    private void waitIdle(StreamBufferTest.Fake f) throws Exception {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while ((f.inFlight.get() > 0 || pool.aheadInFlight.get() > 0) && System.nanoTime() < until) {
            Thread.sleep(5);
        }
    }

    @Test
    void aReadInsideAChunkIsFetchedFromWhereItReadsAndAtMostAboutOneMebibyteFurther() throws Exception {
        long size = 20L * MiB;
        StreamBufferTest.Fake f = new StreamBufferTest.Fake(size);
        StreamBuffer b = buffer(f, size);
        long at = 6L * MiB + 100; // inside chunk 1 (4..8 MiB), 2 MiB past its head
        assertThat(read(b, at, 4096)).isEqualTo(StreamBufferTest.expected(at, 4096));
        waitIdle(f);
        assertThat(f.fetches).isNotEmpty();
        long[] first = f.fetches.get(0);
        assertThat(first[0]).as("starts at the read's block, not the chunk head").isEqualTo(6L * MiB);
        assertThat(first[1]).as("read + at most 1 MiB, rounded to whole blocks").isLessThanOrEqualTo(MiB + 2L * UNIT);
        assertThat(f.fetches).allSatisfy(x -> assertThat(x[0]).isGreaterThanOrEqualTo(6L * MiB));
    }

    @Test
    void aReadAtAChunkStartFetchesTheWholeChunkInOneRequest() throws Exception {
        long size = 20L * MiB;
        StreamBufferTest.Fake f = new StreamBufferTest.Fake(size);
        StreamBuffer b = buffer(f, size);
        assertThat(read(b, 8L * MiB, 4096)).isEqualTo(StreamBufferTest.expected(8L * MiB, 4096));
        waitIdle(f);
        assertThat(f.fetches.get(0)).containsExactly(8L * MiB, ALIGN);
    }

    @Test
    void sequentialPlaybackIsByteExactAndNoRequestCrossesAChunkBoundary() throws Exception {
        long size = 21L * MiB + 12_345; // last chunk is short
        StreamBufferTest.Fake f = new StreamBufferTest.Fake(size);
        StreamBuffer b = buffer(f, size);
        for (long p = 0; p < size; p += 64 * KiB) {
            int n = (int) Math.min(64 * KiB, size - p);
            assertThat(read(b, p, n)).isEqualTo(StreamBufferTest.expected(p, n));
        }
        waitIdle(f);
        assertThat(f.fetches).allSatisfy(x -> assertThat(x[0] / ALIGN).as("one chunk per request")
                .isEqualTo((x[0] + x[1] - 1) / ALIGN));
        // Every chunk was fetched from its head as one whole request (cacheable), never twice.
        assertThat(f.fetches).allSatisfy(x -> assertThat(x[0] % ALIGN).isZero());
        assertThat(f.fetchedBytes()).isEqualTo(size);
    }

    @Test
    void aSeekIntoAChunkThenPlayingOnFetchesTheRestOfThatChunkThenWholeChunks() throws Exception {
        long size = 24L * MiB;
        StreamBufferTest.Fake f = new StreamBufferTest.Fake(size);
        StreamBuffer b = buffer(f, size);
        long start = 9L * MiB + 300 * KiB;
        for (long p = start; p < start + 10L * MiB; p += 64 * KiB) {
            assertThat(read(b, p, 64 * KiB)).isEqualTo(StreamBufferTest.expected(p, 64 * KiB));
        }
        waitIdle(f);
        assertThat(f.fetches).allSatisfy(x -> {
            assertThat(x[0]).as("nothing before the seek point").isGreaterThanOrEqualTo(9L * MiB);
            assertThat(x[0] / ALIGN).isEqualTo((x[0] + x[1] - 1) / ALIGN);
        });
        // After the partial chunk, later chunks are requested from their heads (cacheable).
        assertThat(f.fetches.stream().filter(x -> x[0] >= 12L * MiB)).isNotEmpty()
                .allSatisfy(x -> assertThat(x[0] % ALIGN).isZero());
    }
}
