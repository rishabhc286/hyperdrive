package com.hyperdrive.agent.read;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;
import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The encrypted chunk cache against a deterministic fake provider (no network). */
class ChunkCacheTest {

    static final int C = ChunkCache.CHUNK_SIZE;
    static final String REV1 = "0123456789a";
    static final String REV2 = "0123456789b";
    static final byte[] MARKER = "HYPERDRIVE-PLAINTEXT-MARKER-".getBytes(StandardCharsets.US_ASCII);

    @TempDir
    Path temp;

    /** Fake provider: content per (fileId, rev); optional gate; records every range fetched. */
    static final class FakeSource implements RangeReader {
        final Map<String, byte[]> content = new ConcurrentHashMap<>();
        final List<long[]> calls = new CopyOnWriteArrayList<>();
        final AtomicInteger cancelledFetches = new AtomicInteger();
        volatile boolean confirmRevision = true;
        volatile CountDownLatch gate;
        volatile CountDownLatch entered = new CountDownLatch(1);
        volatile ReadException failWith;

        @Override
        public ProviderReader.Result read(Credential credential, String fileId, long start, long endInclusive,
                long expectedSize, String expectedRevision, CancelToken cancel) throws ReadException {
            calls.add(new long[] {start, endInclusive});
            entered.countDown();
            CountDownLatch g = gate;
            if (g != null) {
                try {
                    while (!g.await(5, TimeUnit.MILLISECONDS)) {
                        if (cancel.isCancelled()) {
                            cancelledFetches.incrementAndGet();
                            throw new ReadException("cancelled", 409);
                        }
                    }
                } catch (InterruptedException e) {
                    throw new ReadException("cancelled", 409);
                }
            }
            if (cancel.isCancelled()) {
                cancelledFetches.incrementAndGet();
                throw new ReadException("cancelled", 409);
            }
            if (failWith != null) {
                throw failWith;
            }
            byte[] file = content.get(fileId + "@" + expectedRevision);
            if (file == null) {
                throw new ReadException("not_found", 404);
            }
            byte[] slice = Arrays.copyOfRange(file, (int) start, (int) endInclusive + 1);
            boolean pinned = credential.provider() == Provider.DROPBOX && expectedRevision != null;
            return new ProviderReader.Result(slice, slice.length, pinned, confirmRevision ? expectedRevision : null);
        }
    }

    private FakeSource source;
    private ChunkCache cache;
    private final UUID user = UUID.randomUUID();
    private final byte[] key = randomKey();
    private Credential box;

    static byte[] randomKey() {
        byte[] k = new byte[32];
        new SecureRandom().nextBytes(k);
        return k;
    }

    static Credential credential(Provider provider, UUID account) {
        return new Credential("hdh_test", provider, account, "sl.test-token-0123456789", Instant.now().plusSeconds(3600),
                Instant.now().plusSeconds(1200), provider == Provider.DROPBOX ? "777" : null);
    }

    static byte[] file(int size, long seed) {
        byte[] b = new byte[size];
        new java.util.Random(seed).nextBytes(b);
        for (int i = 0; i + MARKER.length <= size; i += 997) {
            System.arraycopy(MARKER, 0, b, i, MARKER.length);
        }
        return b;
    }

    @BeforeEach
    void setUp() {
        source = new FakeSource();
        cache = new ChunkCache(temp.resolve("cache"), source, m -> { });
        cache.startSession(user, key, false);
        box = credential(Provider.DROPBOX, UUID.randomUUID());
    }

    @AfterEach
    void tearDown() {
        cache.shutdown();
    }

    private ChunkCache.Served read(Credential cred, String fileId, String rev, long size, long offset, long end)
            throws ReadException {
        return cache.read(cred, fileId, rev, size, offset, end, new CancelToken());
    }

    private List<Path> cacheFiles() throws Exception {
        Path root = temp.resolve("cache");
        if (!Files.exists(root)) {
            return List.of();
        }
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(Files::isRegularFile).toList();
        }
    }

    // --- Chunk model -------------------------------------------------------------------------

    @Test
    void crossBoundaryReadFetchesBothAlignedChunksOnceThenHits() throws Exception {
        byte[] f = file(2 * C + 5, 1);
        source.content.put("id:a@" + REV1, f);
        ChunkCache.Served miss = read(box, "id:a", REV1, f.length, C - 100, C + 100);

        assertThat(miss.outcome()).isEqualTo(ChunkCache.Outcome.MISS);
        assertThat(miss.data()).isEqualTo(Arrays.copyOfRange(f, C - 100, C + 100));
        assertThat(source.calls).extracting(c -> c[0] + "-" + c[1])
                .containsExactlyInAnyOrder("0-" + (C - 1), C + "-" + (2L * C - 1));
        assertThat(miss.providerBytes()).isEqualTo(2L * C); // amplification is reported, not hidden

        ChunkCache.Served hit = read(box, "id:a", REV1, f.length, C - 100, C + 100);
        assertThat(hit.outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(hit.data()).isEqualTo(miss.data());
        assertThat(hit.providerBytes()).isZero();
        assertThat(hit.cacheBytes()).isEqualTo(200);
        assertThat(source.calls).hasSize(2); // no provider content request on a hit

        ChunkCache.Status st = cache.status();
        assertThat(st.counters()).containsEntry("hits", 2L).containsEntry("misses", 2L)
                .containsEntry("bytesRequested", 400L).containsEntry("providerBytesFetched", 2L * C)
                .containsEntry("bytesServedFromCache", 200L);
        assertThat(st.store().entries()).isEqualTo(2);
        assertThat(st.store().encryptedBytes()).isEqualTo(2L * (C + CacheCrypto.OVERHEAD));
    }

    @Test
    void finalPartialChunkIsStoredAtItsRealLengthAndPartialHitsAreReported() throws Exception {
        byte[] f = file(C + 10, 2);
        source.content.put("id:b@" + REV1, f);
        ChunkCache.Served tail = read(box, "id:b", REV1, f.length, C, C + 10);
        assertThat(tail.data()).isEqualTo(Arrays.copyOfRange(f, C, C + 10));
        assertThat(source.calls.get(0)).containsExactly(C, C + 9L);
        assertThat(cache.status().store().encryptedBytes()).isEqualTo(10 + CacheCrypto.OVERHEAD);

        ChunkCache.Served across = read(box, "id:b", REV1, f.length, C - 5, C + 10);
        assertThat(across.outcome()).isEqualTo(ChunkCache.Outcome.PARTIAL);
        assertThat(across.data()).isEqualTo(Arrays.copyOfRange(f, C - 5, C + 10));
        assertThat(across.cacheBytes()).isEqualTo(10);
    }

    // --- Eligibility and isolation -----------------------------------------------------------

    @Test
    void onlyEnforcedDropboxRevisionsAreEligible() {
        assertThat(cache.bypassReason(Provider.GOOGLE_DRIVE, "headRev1")).isEqualTo("provider_not_version_bound");
        assertThat(cache.bypassReason(Provider.DROPBOX, null)).isEqualTo("version_unknown");
        assertThat(cache.bypassReason(Provider.DROPBOX, REV1)).isNull();
        cache.store().setBudgetForTest(0);
        assertThat(cache.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_disabled");
        ChunkCache noKey = new ChunkCache(temp.resolve("other"), source, m -> { });
        assertThat(noKey.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_key_unavailable");
        noKey.shutdown();
    }

    @Test
    void anUnconfirmedRevisionIsServedButNeverAdmitted() throws Exception {
        byte[] f = file(1000, 3);
        source.content.put("id:c@" + REV1, f);
        source.confirmRevision = false;
        ChunkCache.Served s = read(box, "id:c", REV1, f.length, 0, 1000);
        assertThat(s.data()).isEqualTo(f);
        assertThat(s.notAdmittedReason()).isEqualTo("revision_unconfirmed");
        assertThat(cacheFiles()).isEmpty();
    }

    @Test
    void fetchEvidenceIsLoggedWithoutTokensIdsOrContent() throws Exception {
        List<String> lines = new java.util.concurrent.CopyOnWriteArrayList<>();
        ChunkCache logged = new ChunkCache(temp.resolve("logged"), source, lines::add);
        logged.startSession(user, key, false);
        try {
            byte[] f = file(1000, 30);
            source.content.put("id:secretName@" + REV1, f);
            logged.read(box, "id:secretName", REV1, f.length, 0, 1000, new CancelToken());
            source.confirmRevision = false;
            source.content.put("id:other@" + REV1, f);
            logged.read(box, "id:other", REV1, f.length, 0, 1000, new CancelToken());
        } finally {
            logged.shutdown();
        }
        List<String> evidence = lines.stream().filter(l -> l.startsWith("Cache chunk fetch:")).toList();
        assertThat(evidence).hasSize(2);
        assertThat(evidence.get(0)).contains("provider=DROPBOX", "range=0-999", "validatedBytes=1000", "responseRev=match",
                "admission=stored");
        assertThat(evidence.get(1)).contains("responseRev=absent", "admission=revision_unconfirmed");
        assertThat(String.join(" | ", evidence)).doesNotContain(box.accessToken, box.handle, "secretName", REV1,
                box.accountId().toString());
    }

    @Test
    void revisionsAccountsAndUsersNeverShareEntries() throws Exception {
        byte[] v1 = file(1000, 4);
        byte[] v2 = file(1000, 5);
        source.content.put("id:d@" + REV1, v1);
        source.content.put("id:d@" + REV2, v2);
        assertThat(read(box, "id:d", REV1, 1000, 0, 1000).data()).isEqualTo(v1);
        assertThat(read(box, "id:d", REV2, 1000, 0, 1000).data()).isEqualTo(v2);
        assertThat(read(box, "id:d", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(read(box, "id:d", REV2, 1000, 0, 1000).data()).isEqualTo(v2);

        Credential otherAccount = credential(Provider.DROPBOX, UUID.randomUUID());
        assertThat(read(otherAccount, "id:d", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.MISS);

        UUID otherUser = UUID.randomUUID();
        cache.startSession(otherUser, randomKey(), true); // a different user: the first user's files are removed
        assertThat(cache.status().store().entries()).isZero();
        assertThat(read(box, "id:d", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.MISS);
    }

    // --- Concurrency ---------------------------------------------------------------------------

    @Test
    void concurrentMissesForOneChunkShareASingleFetch() throws Exception {
        byte[] f = file(1000, 6);
        source.content.put("id:e@" + REV1, f);
        source.gate = new CountDownLatch(1);
        List<CompletableFuture<byte[]>> reads = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            reads.add(CompletableFuture.supplyAsync(() -> {
                try {
                    return read(box, "id:e", REV1, 1000, 0, 1000).data();
                } catch (ReadException e) {
                    throw new IllegalStateException(e);
                }
            }));
        }
        assertThat(source.entered.await(5, TimeUnit.SECONDS)).isTrue();
        Thread.sleep(100);
        source.gate.countDown();
        for (CompletableFuture<byte[]> r : reads) {
            assertThat(r.get(5, TimeUnit.SECONDS)).isEqualTo(f);
        }
        assertThat(source.calls).hasSize(1);
    }

    @Test
    void oneWaiterCancellingDoesNotCancelTheOthers() throws Exception {
        byte[] f = file(1000, 7);
        source.content.put("id:f@" + REV1, f);
        source.gate = new CountDownLatch(1);
        CancelToken first = new CancelToken();
        CancelToken second = new CancelToken();
        CompletableFuture<Object> a = CompletableFuture.supplyAsync(() -> attempt(first, "id:f"));
        assertThat(source.entered.await(5, TimeUnit.SECONDS)).isTrue();
        CompletableFuture<Object> b = CompletableFuture.supplyAsync(() -> attempt(second, "id:f"));
        Thread.sleep(100);
        first.cancel();
        assertThat(a.get(5, TimeUnit.SECONDS)).isEqualTo("cancelled");
        source.gate.countDown();
        assertThat(b.get(5, TimeUnit.SECONDS)).isEqualTo(f);
        assertThat(source.cancelledFetches.get()).isZero();
        assertThat(source.calls).hasSize(1);
    }

    @Test
    void readsSharingOneFetchReportItsProviderBytesOnlyOnce() throws Exception {
        final int CHUNK = ChunkCache.CHUNK_SIZE;
        byte[] f = file(CHUNK + 100, 77);
        source.content.put("id:share@" + REV1, f);
        source.gate = new CountDownLatch(1);
        var pool = java.util.concurrent.Executors.newFixedThreadPool(4);
        try {
            List<java.util.concurrent.Future<ChunkCache.Served>> reads = new java.util.ArrayList<>();
            for (int i = 0; i < 4; i++) {
                long at = i * 1000L;
                reads.add(pool.submit(() -> read(box, "id:share", REV1, f.length, at, at + 500)));
            }
            Thread.sleep(200); // all four are waiting for the same chunk
            source.gate.countDown();
            long reported = 0;
            for (var r : reads) {
                reported += r.get(5, TimeUnit.SECONDS).providerBytes();
            }
            assertThat(source.calls).hasSize(1); // one provider request
            assertThat(reported).isEqualTo(CHUNK); // ...reported once, not once per waiting read
            assertThat(cache.status().counters().get("providerBytesFetched")).isEqualTo((long) CHUNK);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void theSharedFetchIsCancelledWhenEveryWaiterLeaves() throws Exception {
        source.content.put("id:g@" + REV1, file(1000, 8));
        source.gate = new CountDownLatch(1);
        CancelToken only = new CancelToken();
        CompletableFuture<Object> a = CompletableFuture.supplyAsync(() -> attempt(only, "id:g"));
        assertThat(source.entered.await(5, TimeUnit.SECONDS)).isTrue();
        only.cancel();
        assertThat(a.get(5, TimeUnit.SECONDS)).isEqualTo("cancelled");
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (source.cancelledFetches.get() == 0 && System.nanoTime() < deadline) {
            Thread.sleep(10);
        }
        assertThat(source.cancelledFetches.get()).isEqualTo(1);
        assertThat(cacheFiles()).isEmpty();
    }

    private Object attempt(CancelToken token, String id) {
        try {
            return cache.read(box, id, REV1, 1000, 0, 1000, token).data();
        } catch (ReadException e) {
            return e.code();
        }
    }

    // --- Budget and LRU ------------------------------------------------------------------------

    @Test
    void leastRecentlyUsedEntriesAreEvictedFirst() throws Exception {
        int entry = 1000 + CacheCrypto.OVERHEAD;
        cache.store().setBudgetForTest(3L * entry);
        for (String id : List.of("id:h1", "id:h2", "id:h3", "id:h4")) {
            source.content.put(id + "@" + REV1, file(1000, id.hashCode()));
        }
        read(box, "id:h1", REV1, 1000, 0, 1000);
        read(box, "id:h2", REV1, 1000, 0, 1000);
        read(box, "id:h3", REV1, 1000, 0, 1000);
        assertThat(read(box, "id:h1", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT); // h1 now MRU
        read(box, "id:h4", REV1, 1000, 0, 1000); // evicts h2, the LRU

        assertThat(cache.status().counters()).containsEntry("evictions", 1L);
        assertThat(read(box, "id:h1", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(read(box, "id:h3", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(read(box, "id:h2", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.MISS);
        assertThat(cache.status().store().encryptedBytes()).isLessThanOrEqualTo(3L * entry);
    }

    @Test
    void pinnedEntriesSurviveABudgetCutAndAreEvictedOnceReleased() throws Exception {
        source.content.put("id:i@" + REV1, file(1000, 9));
        read(box, "id:i", REV1, 1000, 0, 1000);
        ChunkStore store = cache.store();
        ChunkStore.Entry e = store.pin(CacheCrypto.userTag(user), cacheFiles().get(0).getFileName().toString());
        assertThat(e).isNotNull();
        store.setBudgetForTest(10);
        assertThat(store.snapshot().entries()).isEqualTo(1);
        assertThat(store.snapshot().overBudget()).isPositive();
        store.unpin(e);
        assertThat(store.snapshot().entries()).isZero();
        assertThat(store.snapshot().overBudget()).isZero();
        assertThat(cacheFiles()).isEmpty();
    }

    @Test
    void aFullCacheServesTheReadWithoutAdmittingIt() throws Exception {
        cache.store().setBudgetForTest(500); // smaller than one entry
        byte[] f = file(1000, 10);
        source.content.put("id:j@" + REV1, f);
        ChunkCache.Served s = read(box, "id:j", REV1, 1000, 0, 1000);
        assertThat(s.data()).isEqualTo(f);
        assertThat(s.notAdmittedReason()).isEqualTo("cache_full");
        assertThat(cacheFiles()).isEmpty();
    }

    @Test
    void reservationsCountAgainstTheBudgetSoTempSpaceIsBounded() {
        ChunkStore store = cache.store();
        store.setBudgetForTest(2500);
        ChunkStore.Reservation one = store.reserve(CacheCrypto.userTag(user), "x", 1200);
        ChunkStore.Reservation two = store.reserve(CacheCrypto.userTag(user), "y", 1200);
        assertThat(one).isNotNull();
        assertThat(two).isNotNull();
        assertThat(store.reserve(CacheCrypto.userTag(user), "z", 1200)).isNull();
        assertThat(store.snapshot().tempBytes()).isEqualTo(2400);
        store.release(one);
        store.release(two);
        assertThat(store.snapshot().tempBytes()).isZero();
    }

    // --- Batch 15: limit, Off, low disk, folder, accounting ----------------------------------

    /** A disk whose free space the test sets; null volume = the folder's drive is gone. */
    static final class FakeDisk implements DiskSpace {
        volatile long usable = 500L * 1024 * 1024 * 1024;
        volatile long total = 1000L * 1024 * 1024 * 1024; // reserve = 10 GiB (capped)
        volatile boolean gone;

        @Override
        public Volume volume(Path path) {
            return gone ? null : new Volume(usable, total);
        }

        long reserve() {
            return DiskSpace.reserveFor(total);
        }
    }

    private ChunkCache cacheOn(String dir, FakeDisk disk) {
        ChunkCache c = new ChunkCache(temp.resolve(dir), source, m -> { }, disk);
        c.startSession(user, key, false);
        return c;
    }

    private static long hdcBytes(Path root) throws Exception {
        if (!Files.exists(root)) {
            return 0;
        }
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(p -> p.getFileName().toString().endsWith(".hdc")).mapToLong(p -> p.toFile().length()).sum();
        }
    }

    @Test
    void theReserveIsFivePercentOfTheVolumeBetweenTwoAndTenGib() {
        long gib = 1024L * 1024 * 1024;
        assertThat(DiskSpace.reserveFor(10 * gib)).isEqualTo(2 * gib); // floor (5 % would be 0.5 GiB)
        assertThat(DiskSpace.reserveFor(40 * gib)).isEqualTo(2 * gib); // exactly 5 %
        assertThat(DiskSpace.reserveFor(100 * gib)).isEqualTo(5 * gib); // 5 %
        assertThat(DiskSpace.reserveFor(200 * gib)).isEqualTo(10 * gib); // exactly the cap
        assertThat(DiskSpace.reserveFor(1000 * gib)).isEqualTo(10 * gib); // capped (5 % would be 50 GiB)
        assertThat(DiskSpace.reserveFor(16L * 1024 * gib)).isEqualTo(10 * gib);
    }

    @Test
    void lowDiskEvictsLeastRecentlyUsedFirstThenStopsCachingButStillServesReads() throws Exception {
        FakeDisk disk = new FakeDisk();
        ChunkCache c = cacheOn("cache-low", disk);
        try {
            int entry = 1000 + CacheCrypto.OVERHEAD;
            for (String id : List.of("id:d1", "id:d2", "id:d3", "id:d4")) {
                source.content.put(id + "@" + REV1, file(1000, id.hashCode()));
            }
            c.read(box, "id:d1", REV1, 1000, 0, 1000, new CancelToken());
            c.read(box, "id:d2", REV1, 1000, 0, 1000, new CancelToken());
            // Free space just under the reserve plus one entry: one LRU entry (d1) is evicted, d3 stored.
            disk.usable = disk.reserve() + entry / 2;
            ChunkCache.Served d3 = c.read(box, "id:d3", REV1, 1000, 0, 1000, new CancelToken());
            assertThat(d3.notAdmittedReason()).isNull();
            assertThat(c.read(box, "id:d2", REV1, 1000, 0, 1000, new CancelToken()).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
            assertThat(c.status().store().entries()).isEqualTo(2);

            // The disk is (almost) full: everything evictable goes, the chunk isn't stored, the read works.
            disk.usable = 10;
            byte[] expected = file(1000, "id:d4".hashCode());
            ChunkCache.Served d4 = c.read(box, "id:d4", REV1, 1000, 0, 1000, new CancelToken());
            assertThat(d4.data()).isEqualTo(expected);
            assertThat(d4.notAdmittedReason()).isEqualTo("low_disk");
            assertThat(hdcBytes(temp.resolve("cache-low"))).isZero();
            assertThat(c.status().enabled()).isFalse();
            assertThat(c.status().disabledReason()).isEqualTo("low_disk");
            assertThat(c.status().counters()).containsEntry("lowDiskSkips", 1L);

            disk.usable = disk.reserve() * 2; // space came back: caching resumes by itself
            assertThat(c.status().disabledReason()).isNull();
            assertThat(c.read(box, "id:d4", REV1, 1000, 0, 1000, new CancelToken()).notAdmittedReason()).isNull();
        } finally {
            c.shutdown();
        }
    }

    /**
     * A disk whose free space reacts to the cache like a real one: free = what other programs left
     * free minus the cache's own files. Tests change {@code freeWithoutCache} to fill or free the disk.
     */
    static final class RealisticDisk implements DiskSpace {
        final Path cacheRoot;
        final long total = 1000L * 1024 * 1024 * 1024; // reserve = 10 GiB (capped)
        volatile long freeWithoutCache;

        RealisticDisk(Path cacheRoot, long freeWithoutCache) {
            this.cacheRoot = cacheRoot;
            this.freeWithoutCache = freeWithoutCache;
        }

        @Override
        public Volume volume(Path path) {
            try {
                return new Volume(Math.max(0, freeWithoutCache - hdcBytes(cacheRoot)), total);
            } catch (Exception e) {
                return null;
            }
        }

        long reserve() {
            return DiskSpace.reserveFor(total);
        }

        /** The disk reserve is never cut into by the cache. */
        boolean reserveKept() throws Exception {
            return freeWithoutCache - hdcBytes(cacheRoot) >= reserve();
        }
    }

    @Test
    void aNearlyFullDriveFromTheStartStoresNothingAndEveryReadStillWorks() throws Exception {
        int entry = 1000 + CacheCrypto.OVERHEAD;
        Path root = temp.resolve("cache-nearly-full");
        // Room for less than one chunk above the reserve, and the cache is empty.
        RealisticDisk disk = new RealisticDisk(root, DiskSpace.reserveFor(1000L * 1024 * 1024 * 1024) + entry / 2);
        ChunkCache c = new ChunkCache(root, source, m -> { }, disk);
        c.startSession(user, key, false);
        try {
            assertThat(c.status().store().lowDisk()).isTrue();
            assertThat(c.status().disabledReason()).isEqualTo("low_disk");
            for (int i = 0; i < 5; i++) {
                byte[] f = file(1000, 70 + i);
                source.content.put("id:nf" + i + "@" + REV1, f);
                ChunkCache.Served s = c.read(box, "id:nf" + i, REV1, 1000, 0, 1000, new CancelToken());
                assertThat(s.data()).isEqualTo(f);
                assertThat(s.notAdmittedReason()).isEqualTo("low_disk");
                assertThat(disk.reserveKept()).isTrue();
            }
            assertThat(hdcBytes(root)).isZero();
            assertThat(c.status().store().tempBytes()).isZero();
            assertThat(c.status().counters()).containsEntry("lowDiskSkips", 5L);
            assertThat(c.status().store().budget()).isEqualTo(ChunkStore.DEFAULT_BUDGET); // the limit itself is untouched
        } finally {
            c.shutdown();
        }
    }

    @Test
    void whenFreeSpaceShrinksAfterTheLimitWasSetTheCacheShrinksInsteadOfFillingTheDisk() throws Exception {
        int entry = 1000 + CacheCrypto.OVERHEAD;
        Path root = temp.resolve("cache-shrinking");
        RealisticDisk disk = new RealisticDisk(root, 0);
        disk.freeWithoutCache = disk.reserve() + 20L * entry; // plenty of room at first
        ChunkCache c = new ChunkCache(root, source, m -> { }, disk);
        c.startSession(user, key, false);
        c.store().setBudgetForTest(8L * entry); // the limit the user set
        try {
            List<String> order = new ArrayList<>();
            for (int i = 0; i < 6; i++) {
                String id = "id:sh" + i;
                source.content.put(id + "@" + REV1, file(1000, 80 + i));
                c.read(box, id, REV1, 1000, 0, 1000, new CancelToken());
                order.add(id);
            }
            assertThat(c.status().store().entries()).isEqualTo(6);

            // Other programs fill the disk: only 3.5 chunks above the reserve are left for the cache.
            disk.freeWithoutCache = disk.reserve() + 3L * entry + entry / 2;
            for (int i = 6; i < 12; i++) {
                String id = "id:sh" + i;
                byte[] f = file(1000, 80 + i);
                source.content.put(id + "@" + REV1, f);
                ChunkCache.Served s = c.read(box, id, REV1, 1000, 0, 1000, new CancelToken());
                assertThat(s.data()).isEqualTo(f);
                assertThat(s.notAdmittedReason()).isNull(); // still cached: older chunks made room
                assertThat(disk.reserveKept()).as("disk reserve kept after read %d", i).isTrue();
            }
            assertThat(c.status().store().entries()).isEqualTo(3); // below the 8-chunk limit, set by the disk
            assertThat(c.status().store().budget()).isEqualTo(8L * entry); // the user's limit is not rewritten
            assertThat(c.read(box, order.get(0), REV1, 1000, 0, 1000, new CancelToken()).outcome())
                    .isEqualTo(ChunkCache.Outcome.MISS); // the oldest went first
            assertThat(c.status().store().encryptedBytes()).isEqualTo(hdcBytes(root));

            // The disk fills up completely: nothing more is stored, reads go on, caching shows as paused.
            disk.freeWithoutCache = disk.reserve() + entry / 2;
            byte[] f = file(1000, 99);
            source.content.put("id:sh-full@" + REV1, f);
            ChunkCache.Served full = c.read(box, "id:sh-full", REV1, 1000, 0, 1000, new CancelToken());
            assertThat(full.data()).isEqualTo(f);
            assertThat(full.notAdmittedReason()).isEqualTo("low_disk");
            assertThat(hdcBytes(root)).isZero();
            assertThat(disk.reserveKept()).isTrue();
            assertThat(c.status().disabledReason()).isEqualTo("low_disk");

            // Space comes back (room for a full 4 MiB chunk again): caching resumes without any action.
            disk.freeWithoutCache = disk.reserve() + 2L * C;
            assertThat(c.status().disabledReason()).isNull();
            assertThat(c.read(box, "id:sh-full", REV1, 1000, 0, 1000, new CancelToken()).notAdmittedReason()).isNull();
            assertThat(c.status().store().entries()).isEqualTo(1);
        } finally {
            c.shutdown();
        }
    }

    @Test
    void anUnreachableCacheFolderBypassesTheCacheAndReadsStillWork() throws Exception {
        FakeDisk disk = new FakeDisk();
        disk.gone = true;
        ChunkCache c = cacheOn("cache-gone", disk);
        try {
            assertThat(c.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_folder_unavailable");
            assertThat(c.status().disabledReason()).isEqualTo("cache_folder_unavailable");
            assertThat(c.status().store().volume()).isNull();
        } finally {
            c.shutdown();
        }
    }

    @Test
    void offWritesNothingAndLargeAndScatteredReadsStillReturnExactBytes() throws Exception {
        cache.store().setBudgetForTest(0); // "Off" (budget 0)
        byte[] f = file(3 * C + 1234, 31);
        source.content.put("id:off@" + REV1, f);
        assertThat(cache.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_disabled");
        // Off reads never reach ChunkCache.read (ReadService serves them uncached); the cache API
        // itself must also refuse to store anything if a read gets here.
        for (long offset = 0; offset < f.length; offset += C) {
            long end = Math.min(f.length, offset + C);
            ChunkCache.Served s = read(box, "id:off", REV1, f.length, offset, end);
            assertThat(s.data()).isEqualTo(Arrays.copyOfRange(f, (int) offset, (int) end));
            assertThat(s.notAdmittedReason()).isEqualTo("cache_disabled");
        }
        ChunkCache.Served scattered = read(box, "id:off", REV1, f.length, 2L * C - 7, 2L * C + 9);
        assertThat(scattered.data()).isEqualTo(Arrays.copyOfRange(f, 2 * C - 7, 2 * C + 9));
        assertThat(cacheFiles()).isEmpty();
        assertThat(cache.status().disabledReason()).isEqualTo("cache_disabled");
    }

    @Test
    void manyConcurrentReadsNeverPushTheCacheOverItsLimit() throws Exception {
        int entry = 1000 + CacheCrypto.OVERHEAD;
        long budget = 3L * entry;
        cache.store().setBudgetForTest(budget);
        List<String> ids = new ArrayList<>();
        for (int i = 0; i < 24; i++) {
            ids.add("id:cc" + i);
            source.content.put("id:cc" + i + "@" + REV1, file(1000, i));
        }
        java.util.concurrent.atomic.AtomicLong worst = new java.util.concurrent.atomic.AtomicLong();
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(8);
        try {
            List<java.util.concurrent.Future<?>> done = new ArrayList<>();
            for (int round = 0; round < 3; round++) {
                for (String id : ids) {
                    done.add(pool.submit(() -> {
                        ChunkCache.Served s = read(box, id, REV1, 1000, 0, 1000);
                        assertThat(s.data()).isEqualTo(file(1000, Integer.parseInt(id.substring(5))));
                        ChunkStore.Snapshot snap = cache.status().store();
                        worst.accumulateAndGet(snap.encryptedBytes() + snap.tempBytes(), Math::max);
                        return null;
                    }));
                }
            }
            for (java.util.concurrent.Future<?> f : done) {
                f.get(30, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(worst.get()).isLessThanOrEqualTo(budget);
        assertThat(hdcBytes(temp.resolve("cache"))).isLessThanOrEqualTo(budget);
        assertThat(cache.status().store().encryptedBytes()).isEqualTo(hdcBytes(temp.resolve("cache")));
    }

    @Test
    void afterACrashTheRestartedCacheCountsExactlyWhatIsOnDiskAndAppliesTheLimitOldestFirst() throws Exception {
        int entry = 1000 + CacheCrypto.OVERHEAD;
        for (int i = 0; i < 4; i++) {
            source.content.put("id:r" + i + "@" + REV1, file(1000, 40 + i));
            read(box, "id:r" + i, REV1, 1000, 0, 1000);
        }
        // Make the recency order explicit (file times are what a restart sees).
        List<Path> files = new ArrayList<>(cacheFiles());
        long base = System.currentTimeMillis() - 60_000;
        for (int i = 0; i < files.size(); i++) {
            Files.setLastModifiedTime(files.get(i), java.nio.file.attribute.FileTime.fromMillis(base + i * 1000L));
        }
        Path oldest = files.get(0);
        Path newest = files.get(files.size() - 1);
        // "Crash": an in-progress temp file is left behind; no shutdown, no index.
        Path tmp = newest.resolveSibling(newest.getFileName() + ".fedcba9876543210.tmp");
        Files.write(tmp, new byte[entry]);

        ChunkCache restarted = new ChunkCache(temp.resolve("cache"), source, m -> { }, new FakeDisk());
        try {
            ChunkStore.Snapshot snap = restarted.status().store();
            assertThat(Files.exists(tmp)).isFalse();
            assertThat(snap.entries()).isEqualTo(4);
            assertThat(snap.encryptedBytes()).isEqualTo(4L * entry).isEqualTo(hdcBytes(temp.resolve("cache")));
            assertThat(snap.tempBytes()).isZero();

            restarted.store().setBudgetForTest(3L * entry); // a lower limit after restart: the oldest goes
            assertThat(Files.exists(oldest)).isFalse();
            assertThat(Files.exists(newest)).isTrue();
            assertThat(restarted.status().store().encryptedBytes()).isEqualTo(3L * entry)
                    .isEqualTo(hdcBytes(temp.resolve("cache")));
        } finally {
            restarted.shutdown();
        }
    }

    @Test
    void clearingWhileAChunkIsBeingReadLetsThatReadFinishThenDeletesIt() throws Exception {
        byte[] f = file(1000, 51);
        source.content.put("id:cl@" + REV1, f);
        read(box, "id:cl", REV1, 1000, 0, 1000);
        ChunkStore store = cache.store();
        Path chunk = cacheFiles().get(0);
        ChunkStore.Entry inUse = store.pin(CacheCrypto.userTag(user), chunk.getFileName().toString());
        assertThat(inUse).isNotNull();

        ChunkStore.PurgeResult purge = cache.clear(null);
        assertThat(purge.removed()).isEqualTo(1);
        assertThat(store.snapshot().entries()).isZero();
        byte[] stillReadable = ChunkStore.read(inUse); // the reader holding it is not cut off
        assertThat(new CacheCrypto(key).decrypt(new CacheCrypto(key).chunkTag(user, box.accountId(), "DROPBOX", "id:cl", REV1,
                1000, C, 0), stillReadable, 1000)).isEqualTo(f);
        assertThat(store.pin(CacheCrypto.userTag(user), chunk.getFileName().toString())).isNull(); // new readers miss

        store.unpin(inUse);
        assertThat(Files.exists(chunk)).isFalse();
        assertThat(store.snapshot().encryptedBytes()).isZero();
        assertThat(read(box, "id:cl", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.MISS);
    }

    // --- Encryption and corruption -------------------------------------------------------------

    @Test
    void onlyCiphertextReachesTheDisk() throws Exception {
        byte[] f = file(C, 11);
        source.content.put("id:k@" + REV1, f);
        read(box, "id:k", REV1, f.length, 0, f.length);
        List<Path> files = cacheFiles();
        assertThat(files).hasSize(1);
        byte[] onDisk = Files.readAllBytes(files.get(0));
        assertThat(Arrays.copyOf(onDisk, 4)).isEqualTo(CacheCrypto.MAGIC);
        assertThat(onDisk).hasSize(C + CacheCrypto.OVERHEAD);
        assertThat(indexOf(onDisk, MARKER)).isEqualTo(-1);
        String name = files.get(0).getFileName().toString();
        assertThat(name).matches("[0-9a-f]{32}-[0-9a-f]{64}\\.hdc").doesNotContain("id:k").doesNotContain(REV1);
        assertThat(files.get(0).getParent().getFileName().toString()).isEqualTo(CacheCrypto.userTag(user))
                .doesNotContain(user.toString());
    }

    /** Batch 15 secrets check: nothing in the cache folder (names or bytes) carries a secret or an identifier. */
    @Test
    void theCacheFolderHoldsNoTokensKeysIdentifiersOrPlaintext() throws Exception {
        byte[] f = file(2 * C + 77, 61);
        source.content.put("id:secret-file-ID@" + REV1, f);
        read(box, "id:secret-file-ID", REV1, f.length, 0, C);
        read(box, "id:secret-file-ID", REV1, f.length, C, f.length);
        List<Path> files = cacheFiles();
        assertThat(files).hasSize(3);
        List<byte[]> forbidden = List.of(
                box.accessToken.getBytes(StandardCharsets.UTF_8), // provider access token
                box.handle.getBytes(StandardCharsets.UTF_8), // credential handle
                box.accountId().toString().getBytes(StandardCharsets.UTF_8),
                user.toString().getBytes(StandardCharsets.UTF_8),
                "secret-file-ID".getBytes(StandardCharsets.UTF_8),
                REV1.getBytes(StandardCharsets.UTF_8),
                key, // the raw cache key
                java.util.Base64.getEncoder().encode(key),
                java.util.HexFormat.of().formatHex(key).getBytes(StandardCharsets.US_ASCII),
                MARKER); // plaintext file content
        for (Path p : files) {
            byte[] bytes = Files.readAllBytes(p);
            String relative = temp.resolve("cache").relativize(p).toString();
            for (byte[] needle : forbidden) {
                assertThat(indexOf(bytes, needle)).as("content of a cache file").isEqualTo(-1);
                assertThat(relative).doesNotContain(new String(needle, StandardCharsets.ISO_8859_1));
            }
        }
    }


    @Test
    void noKeyMeansNoDiskCacheAtAll() throws Exception {
        ChunkCache noKey = new ChunkCache(temp.resolve("nokey"), source, m -> { });
        assertThat(noKey.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_key_unavailable");
        assertThatThrownBy(() -> noKey.clear(null)).isInstanceOf(ReadException.class);
        assertThat(Files.exists(temp.resolve("nokey"))).isFalse();
        noKey.shutdown();
    }

    @Test
    void everyEncryptionUsesAFreshNonceAndIdentityIsAuthenticated() throws Exception {
        CacheCrypto crypto = new CacheCrypto(key);
        byte[] tag = crypto.chunkTag(user, box.accountId(), "DROPBOX", "id:x", REV1, 10, C, 0);
        byte[] otherTag = crypto.chunkTag(user, box.accountId(), "DROPBOX", "id:x", REV1, 10, C, 1);
        byte[] plain = "0123456789".getBytes(StandardCharsets.US_ASCII);
        byte[] a = crypto.encrypt(tag, plain, plain.length);
        byte[] b = crypto.encrypt(tag, plain, plain.length);
        assertThat(Arrays.copyOfRange(a, 4, 16)).isNotEqualTo(Arrays.copyOfRange(b, 4, 16));
        assertThat(a).isNotEqualTo(b);
        assertThat(crypto.decrypt(tag, a, plain.length)).isEqualTo(plain);
        // Moved to another chunk's name, or the wrong key: authentication fails.
        assertThatThrownBy(() -> crypto.decrypt(otherTag, a, plain.length)).isInstanceOf(CacheCrypto.CorruptChunkException.class);
        assertThatThrownBy(() -> new CacheCrypto(randomKey()).decrypt(tag, a, plain.length))
                .isInstanceOf(CacheCrypto.CorruptChunkException.class);
        assertThatThrownBy(() -> crypto.decrypt(tag, a, plain.length + 1)).isInstanceOf(CacheCrypto.CorruptChunkException.class);
        assertThat(otherTag).isNotEqualTo(tag);
    }

    @Test
    void tamperedChunksAreRejectedRemovedAndRefetchedOnce() throws Exception {
        byte[] f = file(1000, 12);
        source.content.put("id:l@" + REV1, f);
        read(box, "id:l", REV1, 1000, 0, 1000);
        Path chunk = cacheFiles().get(0);
        byte[] bytes = Files.readAllBytes(chunk);
        bytes[100] ^= 0x01;
        Files.write(chunk, bytes);

        ChunkCache.Served again = read(box, "id:l", REV1, 1000, 0, 1000);
        assertThat(again.data()).isEqualTo(f); // the provider's bytes, never the tampered ones
        assertThat(again.outcome()).isEqualTo(ChunkCache.Outcome.MISS);
        assertThat(cache.status().counters()).containsEntry("corruptions", 1L);
        assertThat(source.calls).hasSize(2);
        assertThat(read(box, "id:l", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
    }

    @Test
    void aWrongKeyTurnsEntriesIntoMissesNeverIntoGarbage() throws Exception {
        byte[] f = file(1000, 13);
        source.content.put("id:m@" + REV1, f);
        read(box, "id:m", REV1, 1000, 0, 1000);
        cache.startSession(user, randomKey(), false); // e.g. a restored, different key
        ChunkCache.Served s = read(box, "id:m", REV1, 1000, 0, 1000);
        assertThat(s.data()).isEqualTo(f);
        assertThat(s.outcome()).isEqualTo(ChunkCache.Outcome.MISS);
    }

    // --- Crash recovery ------------------------------------------------------------------------

    @Test
    void restartReconcilesTempFilesMalformedEntriesAndKeepsGoodOnes() throws Exception {
        byte[] f = file(1000, 14);
        source.content.put("id:n@" + REV1, f);
        read(box, "id:n", REV1, 1000, 0, 1000);
        Path good = cacheFiles().get(0);
        Path dir = good.getParent();
        Path tmp = dir.resolve(good.getFileName() + ".0123456789abcdef.tmp");
        Files.write(tmp, new byte[] {1, 2, 3});
        Path bad = dir.resolve("0".repeat(32) + "-" + "1".repeat(64) + ".hdc");
        Files.write(bad, new byte[100]);
        Path unknown = dir.resolve("notes.txt");
        Files.writeString(unknown, "not ours");
        Path outside = temp.resolve("outside.hdc");
        Files.write(outside, new byte[100]);
        cache.shutdown();

        cache = new ChunkCache(temp.resolve("cache"), source, m -> { });
        assertThat(Files.exists(tmp)).isFalse();
        assertThat(Files.exists(bad)).isFalse();
        assertThat(Files.exists(unknown)).isTrue();
        assertThat(Files.exists(outside)).isTrue();
        assertThat(cache.status().store().entries()).isEqualTo(1);
        assertThat(cache.status().store().startupRemoved()).isEqualTo(2);

        cache.startSession(user, key, false);
        assertThat(read(box, "id:n", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
    }

    @Test
    void aFailedFetchNeverLeavesAnEntry() throws Exception {
        source.content.put("id:o@" + REV1, file(1000, 15));
        source.failWith = new ReadException("truncated_response", 502);
        assertThatThrownBy(() -> read(box, "id:o", REV1, 1000, 0, 1000)).isInstanceOf(ReadException.class);
        assertThat(cacheFiles()).isEmpty();
        assertThat(cache.status().store().tempBytes()).isZero();
    }

    // --- Cleanup races -------------------------------------------------------------------------

    private CompletableFuture<Object> gatedRead(String id) throws Exception {
        source.content.put(id + "@" + REV1, file(1000, id.hashCode()));
        source.entered = new CountDownLatch(1);
        source.gate = new CountDownLatch(1);
        CompletableFuture<Object> pending = CompletableFuture.supplyAsync(() -> {
            try {
                return read(box, id, REV1, 1000, 0, 1000);
            } catch (ReadException e) {
                return e.code();
            }
        });
        assertThat(source.entered.await(5, TimeUnit.SECONDS)).isTrue();
        return pending;
    }

    @Test
    void clearingWhileAFetchIsInFlightPreventsLatePublication() throws Exception {
        CompletableFuture<Object> pending = gatedRead("id:p");
        cache.clear(null);
        source.gate.countDown();
        Object result = pending.get(5, TimeUnit.SECONDS);
        assertThat(result).isInstanceOf(ChunkCache.Served.class);
        assertThat(((ChunkCache.Served) result).notAdmittedReason()).isEqualTo("cache_invalidated");
        assertThat(cacheFiles()).isEmpty();
    }

    @Test
    void disconnectCancelsTheFetchAndNothingIsResurrected() throws Exception {
        CompletableFuture<Object> pending = gatedRead("id:q");
        cache.clear(box.accountId());
        box.inFlight.forEach(CancelToken::cancel); // what CredentialRegistry.clear(account) does
        assertThat(pending.get(5, TimeUnit.SECONDS)).isEqualTo("cancelled");
        source.gate.countDown();
        Thread.sleep(100);
        assertThat(cacheFiles()).isEmpty();
    }

    @Test
    void logoutWhileAFetchIsInFlightPublishesNothingAndDropsTheKey() throws Exception {
        CompletableFuture<Object> pending = gatedRead("id:r");
        ChunkStore.PurgeResult purge = cache.endSession(user);
        source.gate.countDown();
        pending.get(5, TimeUnit.SECONDS);
        assertThat(purge.failed()).isZero();
        assertThat(cacheFiles()).isEmpty();
        assertThat(cache.bypassReason(Provider.DROPBOX, REV1)).isEqualTo("cache_key_unavailable");
    }

    @Test
    void aReadAfterTheSessionEndedReturnsNullSoTheCallerServesItUncached() throws Exception {
        source.content.put("id:u@" + REV1, file(100, 18));
        cache.endSession(user);
        assertThat(read(box, "id:u", REV1, 100, 0, 100)).isNull();
        assertThat(source.calls).isEmpty();
    }

    @Test
    void disconnectingOneAccountKeepsTheOthers() throws Exception {
        Credential other = credential(Provider.DROPBOX, UUID.randomUUID());
        source.content.put("id:s@" + REV1, file(1000, 16));
        read(box, "id:s", REV1, 1000, 0, 1000);
        read(other, "id:s", REV1, 1000, 0, 1000);
        ChunkStore.PurgeResult purge = cache.clear(box.accountId());
        assertThat(purge.removed()).isEqualTo(1);
        assertThat(read(other, "id:s", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(read(box, "id:s", REV1, 1000, 0, 1000).outcome()).isEqualTo(ChunkCache.Outcome.MISS);
    }

    @Test
    void deletionFailuresAreReportedNotHidden() throws Exception {
        source.content.put("id:t@" + REV1, file(1000, 17));
        read(box, "id:t", REV1, 1000, 0, 1000);
        Path chunk = cacheFiles().get(0);
        Files.delete(chunk);
        Files.createDirectory(chunk); // something that can't be removed as a file
        Files.writeString(chunk.resolve("blocker"), "x");
        ChunkStore.PurgeResult purge = cache.clear(null);
        assertThat(purge.failed()).isEqualTo(1);
        assertThat(cache.status().store().lastCleanup().failed()).isEqualTo(1);
    }

    private static int indexOf(byte[] haystack, byte[] needle) {
        outer:
        for (int i = 0; i + needle.length <= haystack.length; i++) {
            for (int j = 0; j < needle.length; j++) {
                if (haystack[i + j] != needle[j]) {
                    continue outer;
                }
            }
            return i;
        }
        return -1;
    }

    // --- Batch 10.6: early prefix of a whole-chunk miss; admission unchanged -----------------------

    /** Wraps FakeSource: reports a validated prefix, then holds the rest until released (or fails it). */
    static final class ProgressiveSource implements RangeReader {
        final FakeSource inner = new FakeSource();
        final int prefix;
        final CountDownLatch finish = new CountDownLatch(1);
        volatile ReadException failAfterPrefix;

        ProgressiveSource(int prefix) {
            this.prefix = prefix;
        }

        @Override
        public ProviderReader.Result read(Credential credential, String fileId, long start, long endInclusive,
                long expectedSize, String expectedRevision, CancelToken cancel) throws ReadException {
            return read(credential, fileId, start, endInclusive, expectedSize, expectedRevision, cancel, null);
        }

        @Override
        public ProviderReader.Result read(Credential credential, String fileId, long start, long endInclusive,
                long expectedSize, String expectedRevision, CancelToken cancel, ReadProgress progress) throws ReadException {
            ProviderReader.Result full = inner.read(credential, fileId, start, endInclusive, expectedSize, expectedRevision,
                    cancel);
            byte[] arriving = new byte[full.length()];
            System.arraycopy(full.data(), 0, arriving, 0, Math.min(prefix, full.length()));
            if (progress != null) {
                progress.available(arriving, Math.min(prefix, full.length()));
            }
            try {
                while (!finish.await(5, TimeUnit.MILLISECONDS)) {
                    if (cancel.isCancelled()) {
                        throw new ReadException("cancelled", 409);
                    }
                }
            } catch (InterruptedException e) {
                throw new ReadException("cancelled", 409);
            }
            if (failAfterPrefix != null) {
                throw failAfterPrefix;
            }
            System.arraycopy(full.data(), 0, arriving, 0, full.length());
            return new ProviderReader.Result(arriving, full.length(), full.revisionPinned(), full.revision());
        }
    }

    @Test
    void aWholeChunkMissReportsItsValidatedPrefixEarlyAndIsAdmittedOnlyWhenComplete() throws Exception {
        ProgressiveSource src = new ProgressiveSource(100_000);
        byte[] f = file(2 * C, 41);
        src.inner.content.put("id:p@" + REV1, f);
        ChunkCache c = new ChunkCache(temp.resolve("cache-p"), src, m -> { });
        c.startSession(user, key, false);
        try {
            CountDownLatch early = new CountDownLatch(1);
            java.util.concurrent.atomic.AtomicReference<byte[]> seen = new java.util.concurrent.atomic.AtomicReference<>();
            CompletableFuture<ChunkCache.Served> served = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:p", REV1, f.length, 0, C, new CancelToken(), (data, n) -> {
                        seen.set(Arrays.copyOf(data, n));
                        early.countDown();
                    });
                } catch (ReadException e) {
                    throw new RuntimeException(e);
                }
            });
            assertThat(early.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(seen.get()).isEqualTo(Arrays.copyOf(f, 100_000));
            assertThat(served.isDone()).isFalse();
            assertThat(c.status().store().entries()).as("nothing admitted before the whole chunk").isZero();
            src.finish.countDown();
            assertThat(served.get(5, TimeUnit.SECONDS).data()).isEqualTo(Arrays.copyOf(f, C));
            assertThat(c.status().store().entries()).isEqualTo(1);

            // A partial-chunk read or a hit never reports early (nothing to gain, and never other bytes).
            java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
            c.read(box, "id:p", REV1, f.length, 10, 100, new CancelToken(), (d, n) -> calls.incrementAndGet());
            c.read(box, "id:p", REV1, f.length, 0, C, new CancelToken(), (d, n) -> calls.incrementAndGet());
            assertThat(calls.get()).isZero();
        } finally {
            c.shutdown();
        }
    }

    @Test
    void aChunkFailingAfterItsPrefixIsNeverAdmittedAndFailsTheRead() throws Exception {
        ProgressiveSource src = new ProgressiveSource(50_000);
        byte[] f = file(C, 42);
        src.inner.content.put("id:q@" + REV1, f);
        src.failAfterPrefix = new ReadException("truncated_response", 502);
        src.finish.countDown();
        ChunkCache c = new ChunkCache(temp.resolve("cache-q"), src, m -> { });
        c.startSession(user, key, false);
        try {
            java.util.concurrent.atomic.AtomicInteger reported = new java.util.concurrent.atomic.AtomicInteger();
            assertThatThrownBy(() -> c.read(box, "id:q", REV1, f.length, 0, C, new CancelToken(),
                    (d, n) -> reported.set(n))).extracting(e -> ((ReadException) e).code()).isEqualTo("truncated_response");
            assertThat(reported.get()).isEqualTo(50_000);
            assertThat(c.status().store().entries()).isZero();
            assertThat(cacheFilesUnder(temp.resolve("cache-q"))).isEmpty();
        } finally {
            c.shutdown();
        }
    }

    private static List<Path> cacheFilesUnder(Path root) throws Exception {
        if (!Files.exists(root)) {
            return List.of();
        }
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(Files::isRegularFile).filter(p -> p.toString().endsWith(".hdc")).toList();
        }
    }

    @Test
    void readExactlyReportsProgressOnlyForBytesItReceived() throws Exception {
        byte[] body = file(100_000, 43);
        List<Integer> seen = new CopyOnWriteArrayList<>();
        java.io.InputStream slow = new java.io.ByteArrayInputStream(body) {
            @Override
            public synchronized int read(byte[] b, int off, int len) {
                return super.read(b, off, Math.min(len, 7_000)); // a network delivers in pieces
            }
        };
        byte[] got = ProviderReader.readExactly(slow, body.length, (data, n) -> {
            seen.add(n);
            assertThat(Arrays.copyOf(data, n)).isEqualTo(Arrays.copyOf(body, n));
        });
        assertThat(got).isEqualTo(body);
        assertThat(seen).isSorted().last().isEqualTo(body.length);
        assertThat(seen.get(0)).isGreaterThanOrEqualTo(ProviderReader.PROGRESS_STEP);
        java.io.InputStream shortBody = new java.io.ByteArrayInputStream(Arrays.copyOf(body, 40_000));
        assertThatThrownBy(() -> ProviderReader.readExactly(shortBody, body.length, (d, n) -> { }))
                .extracting(e -> ((ReadException) e).code()).isEqualTo("truncated_response");
    }

    /** An application reader (finishForCache) whose progress is captured. */
    static ReadProgress appReader(java.util.concurrent.atomic.AtomicInteger seen) {
        return new ReadProgress() {
            @Override
            public void available(byte[] data, int available) {
                seen.set(available);
            }

            @Override
            public boolean finishForCache() {
                return true;
            }
        };
    }

    @Test
    void aStreamingChunkAnApplicationReadFinishesIntoTheCacheAfterItsReaderLeftAndANewReaderJoinsIt() throws Exception {
        ProgressiveSource src = new ProgressiveSource(100_000);
        byte[] f = file(C, 44);
        src.inner.content.put("id:o@" + REV1, f);
        ChunkCache c = new ChunkCache(temp.resolve("cache-o"), src, m -> { });
        c.startSession(user, key, false);
        try {
            // Reader 1 gets the prefix, then leaves (its handle closed): the fetch keeps going.
            java.util.concurrent.atomic.AtomicInteger seen1 = new java.util.concurrent.atomic.AtomicInteger();
            CancelToken t1 = new CancelToken();
            CompletableFuture<Object> r1 = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:o", REV1, f.length, 0, C, t1, appReader(seen1));
                } catch (ReadException e) {
                    return e;
                }
            });
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (seen1.get() == 0 && System.nanoTime() < until) {
                Thread.sleep(5);
            }
            t1.cancel();
            assertThat(r1.get(5, TimeUnit.SECONDS)).isInstanceOf(ReadException.class);
            assertThat(c.status().counters()).containsEntry("orphanFills", 1L);

            // Reader 2 (the next open) joins the running fetch: its prefix at once, no new provider request.
            java.util.concurrent.atomic.AtomicInteger seen2 = new java.util.concurrent.atomic.AtomicInteger();
            CompletableFuture<ChunkCache.Served> r2 = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:o", REV1, f.length, 0, C, new CancelToken(), appReader(seen2));
                } catch (ReadException e) {
                    throw new RuntimeException(e);
                }
            });
            until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (seen2.get() == 0 && System.nanoTime() < until) {
                Thread.sleep(5);
            }
            assertThat(seen2.get()).isEqualTo(100_000);
            src.finish.countDown();
            assertThat(r2.get(5, TimeUnit.SECONDS).data()).isEqualTo(f);
            assertThat(src.inner.calls).hasSize(1);
            assertThat(c.status().store().entries()).as("admitted under the unchanged rules").isEqualTo(1);
        } finally {
            c.shutdown();
        }
    }

    @Test
    void readAheadOrAnUnmountNeverLeavesAnOrphanFillRunning() throws Exception {
        ProgressiveSource src = new ProgressiveSource(100_000);
        byte[] f = file(2 * C, 45);
        src.inner.content.put("id:r@" + REV1, f);
        ChunkCache c = new ChunkCache(temp.resolve("cache-r"), src, m -> { });
        c.startSession(user, key, false);
        try {
            // Read-ahead (finishForCache false) that is cancelled stops at once.
            java.util.concurrent.atomic.AtomicInteger seen = new java.util.concurrent.atomic.AtomicInteger();
            CancelToken t = new CancelToken();
            CompletableFuture<Object> ahead = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:r", REV1, f.length, 0, C, t, (d, n) -> seen.set(n));
                } catch (ReadException e) {
                    return e;
                }
            });
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (seen.get() == 0 && System.nanoTime() < until) {
                Thread.sleep(5);
            }
            t.cancel();
            assertThat(ahead.get(5, TimeUnit.SECONDS)).isInstanceOf(ReadException.class);
            assertThat(c.status().counters()).containsEntry("orphanFills", 0L);

            // An application's orphan fill is cancelled by unmount (cancelOrphans): nothing admitted.
            java.util.concurrent.atomic.AtomicInteger seen2 = new java.util.concurrent.atomic.AtomicInteger();
            CancelToken t2 = new CancelToken();
            CompletableFuture<Object> app = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:r", REV1, f.length, C, 2L * C, t2, appReader(seen2));
                } catch (ReadException e) {
                    return e;
                }
            });
            until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (seen2.get() == 0 && System.nanoTime() < until) {
                Thread.sleep(5);
            }
            t2.cancel();
            app.get(5, TimeUnit.SECONDS);
            assertThat(c.status().counters()).containsEntry("orphanFills", 1L);
            c.cancelOrphans();
            src.finish.countDown();
            Thread.sleep(200);
            assertThat(c.status().store().entries()).isZero();
        } finally {
            c.shutdown();
        }
    }

    @Test
    void readAheadThatAnApplicationReadFromBeforeLeavingFinishesIntoTheCache() throws Exception {
        ProgressiveSource src = new ProgressiveSource(100_000);
        byte[] f = file(C, 46);
        src.inner.content.put("id:u@" + REV1, f);
        ChunkCache c = new ChunkCache(temp.resolve("cache-u"), src, m -> { });
        c.startSession(user, key, false);
        try {
            java.util.concurrent.atomic.AtomicBoolean usedByApp = new java.util.concurrent.atomic.AtomicBoolean();
            java.util.concurrent.atomic.AtomicInteger seen = new java.util.concurrent.atomic.AtomicInteger();
            ReadProgress aheadListener = new ReadProgress() {
                @Override
                public void available(byte[] data, int available) {
                    seen.set(available);
                }

                @Override
                public boolean finishForCache() {
                    return usedByApp.get(); // false when it started listening (read-ahead)
                }
            };
            CancelToken t = new CancelToken();
            CompletableFuture<Object> r = CompletableFuture.supplyAsync(() -> {
                try {
                    return c.read(box, "id:u", REV1, f.length, 0, C, t, aheadListener);
                } catch (ReadException e) {
                    return e;
                }
            });
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (seen.get() == 0 && System.nanoTime() < until) {
                Thread.sleep(5);
            }
            usedByApp.set(true); // an application read from the arriving bytes
            t.cancel(); // its handle closed
            r.get(5, TimeUnit.SECONDS);
            assertThat(c.status().counters()).containsEntry("orphanFills", 1L);
            src.finish.countDown();
            until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (c.status().store().entries() == 0 && System.nanoTime() < until) {
                Thread.sleep(10);
            }
            assertThat(c.status().store().entries()).as("admitted under the unchanged rules").isEqualTo(1);
        } finally {
            c.shutdown();
        }
    }

    // --- Batch 25 (ADR 0015) -------------------------------------------------------------------

    /** The streaming buffer's progress: asks to read from the offset (fromOffset), reports nothing. */
    private static final ReadProgress FROM_OFFSET = new ReadProgress() {
        @Override
        public void available(byte[] data, int available) {
        }

        @Override
        public boolean fromOffset() {
            return true;
        }
    };

    @Test
    void aStreamingReadInsideAnUncachedChunkFetchesExactlyItsRangeAndIsNotCached() throws Exception {
        byte[] f = file(2 * C, 11);
        source.content.put("id:deep@" + REV1, f);
        long at = C + C / 2 + 123;
        ChunkCache.Served s = cache.read(box, "id:deep", REV1, f.length, at, at + 1000, new CancelToken(), FROM_OFFSET);
        assertThat(s.data()).isEqualTo(Arrays.copyOfRange(f, (int) at, (int) at + 1000));
        assertThat(s.notAdmittedReason()).isEqualTo("partial_chunk");
        assertThat(source.calls).hasSize(1);
        assertThat(source.calls.get(0)).containsExactly(at, at + 999); // not the chunk head
        assertThat(cacheFiles()).isEmpty();
        assertThat(cache.status().counters().get("partialChunkReads")).isEqualTo(1);
    }

    @Test
    void aStreamingReadOfOnlyTheHeadOfAChunkDoesNotWaitForTheWholeChunk() throws Exception {
        byte[] f = file(2 * C, 16);
        source.content.put("id:head@" + REV1, f);
        ChunkCache.Served s = cache.read(box, "id:head", REV1, f.length, C, C + 1000, new CancelToken(), FROM_OFFSET);
        assertThat(s.data()).isEqualTo(Arrays.copyOfRange(f, C, C + 1000));
        assertThat(source.calls.get(0)).containsExactly((long) C, (long) C + 999);
        // A whole-chunk streaming read is still fetched whole and cached.
        cache.read(box, "id:head", REV1, f.length, 0, C, new CancelToken(), FROM_OFFSET);
        assertThat(source.calls.get(1)).containsExactly(0L, (long) C - 1);
        assertThat(cacheFiles()).hasSize(1);
    }

    private void awaitCalls(int n) throws InterruptedException {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (source.calls.size() < n && System.nanoTime() < until) {
            Thread.sleep(10);
        }
    }

    @Test
    void afterAReadInsideAChunkTheWholeChunkIsFetchedInTheBackgroundOnceQuietAndALaterReadHits() throws Exception {
        cache.fillIdleNanos(TimeUnit.MILLISECONDS.toNanos(50));
        byte[] f = file(2 * C, 21);
        source.content.put("id:fill@" + REV1, f);
        long at = C + C / 2;
        cache.read(box, "id:fill", REV1, f.length, at, at + 1000, new CancelToken(), FROM_OFFSET);
        awaitCalls(2);
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (cacheFiles().isEmpty() && System.nanoTime() < until) {
            Thread.sleep(10);
        }
        assertThat(source.calls.get(1)).as("the whole chunk, for the cache").containsExactly((long) C, 2L * C - 1);
        assertThat(cacheFiles()).hasSize(1);
        assertThat(cache.status().counters().get("completionFills")).isEqualTo(1);
        ChunkCache.Served again = cache.read(box, "id:fill", REV1, f.length, at, at + 1000, new CancelToken(), FROM_OFFSET);
        assertThat(again.outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(again.data()).isEqualTo(Arrays.copyOfRange(f, (int) at, (int) at + 1000));
        Thread.sleep(300);
        assertThat(source.calls).hasSize(2);
    }

    @Test
    void noBackgroundFillAfterADisconnectOrAClearCache() throws Exception {
        byte[] f = file(3 * C, 22);
        source.content.put("id:nofill@" + REV1, f);
        cache.read(box, "id:nofill", REV1, f.length, C + 5, C + 1005, new CancelToken(), FROM_OFFSET); // queued (quiet time not over)
        box.discarded = true; // what a disconnect does to the account's credential
        Credential other = credential(Provider.DROPBOX, UUID.randomUUID());
        source.content.put("id:nofill2@" + REV1, f);
        cache.read(other, "id:nofill2", REV1, f.length, 2L * C + 5, 2L * C + 1005, new CancelToken(), FROM_OFFSET);
        cache.clear(null);
        cache.fillIdleNanos(TimeUnit.MILLISECONDS.toNanos(20));
        Thread.sleep(800);
        assertThat(source.calls).hasSize(2);
        assertThat(cacheFiles()).isEmpty();
        assertThat(cache.status().counters().get("completionFills")).isZero();
    }

    @Test
    void aStreamingReadInsideACachedChunkIsAHit() throws Exception {
        byte[] f = file(2 * C, 12);
        source.content.put("id:deep2@" + REV1, f);
        read(box, "id:deep2", REV1, f.length, C, 2L * C); // whole chunk 1: stored
        int calls = source.calls.size();
        long at = C + 5000;
        ChunkCache.Served s = cache.read(box, "id:deep2", REV1, f.length, at, at + 100, new CancelToken(), FROM_OFFSET);
        assertThat(s.outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(s.data()).isEqualTo(Arrays.copyOfRange(f, (int) at, (int) at + 100));
        assertThat(source.calls).hasSize(calls);
    }

    @Test
    void readsThatDoNotAskForTheirOffsetKeepTheWholeChunkBehaviour() throws Exception {
        byte[] f = file(C, 13);
        source.content.put("id:deep3@" + REV1, f);
        read(box, "id:deep3", REV1, f.length, 777, 1777); // e.g. Verify read, streaming off
        assertThat(source.calls.get(0)).containsExactly(0L, (long) C - 1);
        assertThat(cacheFiles()).hasSize(1);
    }

    @Test
    void googleIsUncachedWithoutAVersionCheckAndCachedOnlyAfterOneThatStartedLater() throws Exception {
        Credential drive = credential(Provider.GOOGLE_DRIVE, UUID.randomUUID());
        byte[] f = file(C, 14);
        source.content.put("gfile@headRev1", f);
        assertThat(cache.bypassReason(Provider.GOOGLE_DRIVE, "headRev1")).isEqualTo("provider_not_version_bound");

        java.util.List<long[]> checks = new CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicLong fetchDone = new java.util.concurrent.atomic.AtomicLong();
        cache.googleVersionCheck((cred, id, rev, size, after) -> {
            checks.add(new long[] {after, System.nanoTime()});
            return "gfile".equals(id) && "headRev1".equals(rev) && size == C;
        });
        assertThat(cache.bypassReason(Provider.GOOGLE_DRIVE, null)).isEqualTo("version_unknown");
        assertThat(cache.bypassReason(Provider.GOOGLE_DRIVE, "headRev1")).isNull();
        long started = System.nanoTime();
        ChunkCache.Served miss = cache.read(drive, "gfile", "headRev1", C, 0, 100, new CancelToken());
        fetchDone.set(System.nanoTime());
        assertThat(miss.outcome()).isEqualTo(ChunkCache.Outcome.MISS);
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (cache.status().store().entries() == 0 && System.nanoTime() < until) {
            Thread.sleep(10); // admission runs after the read was answered
        }
        assertThat(cache.status().store().entries()).isEqualTo(1);
        assertThat(checks).hasSize(1);
        // The check must start after the moment the chunk had fully arrived (never one from before the fetch).
        assertThat(checks.get(0)[0]).isBetween(started, fetchDone.get());
        assertThat(checks.get(0)[1]).isGreaterThanOrEqualTo(checks.get(0)[0]);
        ChunkCache.Served hit = cache.read(drive, "gfile", "headRev1", C, 50, 150, new CancelToken());
        assertThat(hit.outcome()).isEqualTo(ChunkCache.Outcome.HIT);
        assertThat(hit.data()).isEqualTo(Arrays.copyOfRange(f, 50, 150));
        assertThat(cache.status().counters().get("googleConfirmed")).isEqualTo(1);
    }

    @Test
    void aGoogleChunkWhoseCheckFailsIsServedButNeverCached() throws Exception {
        Credential drive = credential(Provider.GOOGLE_DRIVE, UUID.randomUUID());
        byte[] f = file(C, 15);
        source.content.put("gfile2@headRev1", f);
        cache.googleVersionCheck((cred, id, rev, size, after) -> false); // the file changed meanwhile
        ChunkCache.Served s = cache.read(drive, "gfile2", "headRev1", C, 0, 100, new CancelToken());
        assertThat(s.data()).isEqualTo(Arrays.copyOfRange(f, 0, 100));
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (cache.status().counters().get("googleUnconfirmed") == 0 && System.nanoTime() < until) {
            Thread.sleep(10);
        }
        assertThat(cache.status().counters().get("googleUnconfirmed")).isEqualTo(1);
        assertThat(cacheFiles()).isEmpty();
    }
}
