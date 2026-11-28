package com.hyperdrive.agent.vfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.ChunkCache;
import com.hyperdrive.agent.read.CredentialRegistry;
import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import com.hyperdrive.agent.read.ReadException;
import com.hyperdrive.agent.read.ReadService;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Batch 10.5: mounted reads WITH the memory buffer and read-ahead, through the real ReadService,
 * encrypted ChunkCache, CredentialRegistry and broker (fake provider/backend from VfsReadServiceTest).
 */
class VfsStreamingTest {

    @TempDir
    Path temp;

    static final long MiB = 1024L * 1024;
    private final VfsReadServiceTest.MutableClock clock = new VfsReadServiceTest.MutableClock();
    private final UUID user = UUID.randomUUID();
    private final UUID box = UUID.randomUUID();
    private final UUID drive = UUID.randomUUID();
    private CredentialRegistry credentials;
    private VfsReadServiceTest.Generated provider;
    private VfsReadServiceTest.Meta meta;
    private ChunkCache cache;
    private CredentialBroker broker;
    private VfsReadService service;
    private MountRegistry.Mount mount;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    @BeforeEach
    void setUp() throws Exception {
        credentials = new CredentialRegistry(clock);
        provider = new VfsReadServiceTest.Generated();
        meta = new VfsReadServiceTest.Meta();
        cache = new ChunkCache(temp.resolve("cache"), provider, m -> { });
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        cache.setBudget(20L << 30);
        cache.startSession(user, key, true);
        broker = new CredentialBroker(credentials, clock);
        service = new VfsReadService(new ReadService(credentials, provider, cache), broker, meta, clock,
                Duration.ofSeconds(10), Duration.ofSeconds(5));
        MountRegistry mounts = new MountRegistry(clock);
        MountRegistry.Created created = mounts.create(user, "http://127.0.0.1:18080", "hdm_" + "G".repeat(43),
                clock.instant().plusSeconds(900));
        broker.reset(created.generation());
        mount = mounts.current();
        assertThat(service.streamingSettings().enabled()).as("on by default").isTrue();
    }

    @AfterEach
    void tearDown() {
        service.shutdown();
        cache.shutdown();
        pool.shutdownNow();
    }

    private void dropboxFile(String id, long size, long seed) {
        provider.files.put(id, new VfsReadServiceTest.Generated.File(size, seed, VfsReadServiceTest.REV));
        meta.files.put(box + "/" + id, new MetadataSource.FileMeta(id, "DROPBOX", "FILE", size, VfsReadServiceTest.REV, true));
    }

    private void googleFile(String id, long size, long seed) {
        provider.files.put(id, new VfsReadServiceTest.Generated.File(size, seed, null));
        meta.files.put(drive + "/" + id, new MetadataSource.FileMeta(id, "GOOGLE_DRIVE", "FILE", size, "0Bhead", true));
    }

    private void install(UUID account) throws Exception {
        credentials.install(account.equals(box) ? Provider.DROPBOX : Provider.GOOGLE_DRIVE, account, VfsReadServiceTest.TOKEN,
                clock.instant().plusSeconds(3600), account.equals(box) ? "777" : null);
    }

    private long hdcFiles() throws Exception {
        if (!Files.exists(temp.resolve("cache"))) {
            return 0; // created with the first stored chunk
        }
        try (Stream<Path> s = Files.walk(temp.resolve("cache"))) {
            return s.filter(p -> p.toString().endsWith(".hdc")).count();
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> streaming() {
        return (Map<String, Object>) service.stats().get("streaming");
    }

    private void settle() throws Exception {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (((Number) streaming().get("readAheadInFlight")).intValue() > 0 && System.nanoTime() < until) {
            Thread.sleep(10);
        }
    }

    @Test
    void sequentialReadsOfBothProvidersAreByteExactAndReadAheadIsServedFromMemory() throws Exception {
        long size = 20 * MiB + 321;
        dropboxFile("id:s1", size, 5);
        googleFile("gs1", size, 6);
        install(box);
        install(drive);
        for (String[] f : new String[][] {{"id:s1", box.toString()}, {"gs1", drive.toString()}}) {
            String h = service.open(mount, UUID.fromString(f[1]), f[0], size).handle();
            long seed = f[0].equals("id:s1") ? 5 : 6;
            for (long off = 0; off < size; off += 256 * 1024) {
                ReadService.ReadResult r = service.read(mount, h, off, 256 * 1024);
                int want = (int) Math.min(256 * 1024, size - off);
                assertThat(r.data()).as(f[0] + " @" + off).isEqualTo(VfsReadServiceTest.expected(seed, off, want));
            }
            service.close(mount, h);
        }
        settle();
        Map<String, Object> s = streaming();
        assertThat((Long) s.get("bytesFromBuffer")).as("read-ahead answered reads from memory").isPositive();
        assertThat((Long) s.get("readAheadBytesFetched")).isPositive();
        assertThat((Long) s.get("bytesHeld")).as("closed handles released their memory").isZero();
    }

    @Test
    void persistentCacheRulesAreUnchangedDropboxCachedGoogleNever() throws Exception {
        long size = 16 * MiB;
        googleFile("gs2", size, 7);
        install(drive);
        String g = service.open(mount, drive, "gs2", size).handle();
        for (long off = 0; off < size; off += 512 * 1024) {
            service.read(mount, g, off, 512 * 1024);
        }
        settle();
        assertThat(hdcFiles()).as("Google: nothing persisted, even via read-ahead").isZero();
        dropboxFile("id:s2", size, 8);
        install(box);
        String d = service.open(mount, box, "id:s2", size).handle();
        for (long off = 0; off < size; off += 512 * 1024) {
            service.read(mount, d, off, 512 * 1024);
        }
        settle();
        assertThat(hdcFiles()).as("Dropbox rev-pinned chunks still admitted by the Batch 7 rules").isPositive();
        assertThat(provider.revisionsAsked).allMatch(r -> r.equals("null") || r.equals(VfsReadServiceTest.REV) || r.equals("0Bhead"));
    }

    @Test
    void aRenewalNeededDuringReadAheadIsRequestedOnce() throws Exception {
        long size = 32 * MiB;
        googleFile("gs3", size, 9);
        String h = service.open(mount, drive, "gs3", size).handle();
        Future<Integer> renewals = pool.submit(() -> {
            int answered = 0;
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (System.nanoTime() < until) {
                for (UUID a : broker.poll(mount.generation(), Duration.ofMillis(500))) {
                    broker.install(mount.generation(), Provider.GOOGLE_DRIVE, a, VfsReadServiceTest.TOKEN,
                            clock.instant().plusSeconds(3600), null);
                    answered++;
                }
            }
            return answered;
        });
        for (long off = 0; off < 4 * MiB; off += 256 * 1024) { // sequential: read-ahead starts while renewing
            service.read(mount, h, off, 256 * 1024);
        }
        assertThat(renewals.get(15, TimeUnit.SECONDS)).isEqualTo(1);
        assertThat(broker.requested.get()).isEqualTo(1);
    }

    @Test
    void unmountAndDisconnectDuringReadAheadEndInBoundedTimeWithNothingLeft() throws Exception {
        long size = 64 * MiB;
        googleFile("gs4", size, 10);
        dropboxFile("id:s4", size, 11);
        install(drive);
        install(box);
        String g = service.open(mount, drive, "gs4", size).handle();
        String d = service.open(mount, box, "id:s4", size).handle();
        provider.gate = new java.util.concurrent.CountDownLatch(1);
        Future<?> reader = pool.submit(() -> {
            for (long off = 0; off < 2 * MiB; off += 128 * 1024) {
                try {
                    service.read(mount, g, off, 128 * 1024);
                } catch (ReadException e) {
                    return;
                }
            }
        });
        Thread.sleep(300);
        long t0 = System.nanoTime();
        service.dropAccount(drive); // disconnect while reads/read-ahead hang at the provider
        reader.get(5, TimeUnit.SECONDS);
        service.dropAll(); // unmount
        settle();
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0)).isLessThan(5000);
        assertThat((Long) streaming().get("bytesHeld")).isZero();
        provider.gate.countDown();
        assertThat(VfsReadServiceTest.code(() -> service.read(mount, d, 0, 10))).isEqualTo("stale_handle");
    }

    @Test
    void filesLargerThan4GiBStayExactWithReadAheadAcrossThe32BitBoundary() throws Exception {
        long size = 5L * 1024 * MiB + 99;
        googleFile("gbig", size, 12);
        install(drive);
        String h = service.open(mount, drive, "gbig", size).handle();
        long start = 4L * 1024 * MiB - 3 * MiB;
        for (long off = start; off < start + 8 * MiB; off += 192 * 1024) {
            assertThat(service.read(mount, h, off, 192 * 1024).data()).isEqualTo(VfsReadServiceTest.expected(12, off, 192 * 1024));
        }
        assertThat(service.read(mount, h, size - 50, 1000).data()).isEqualTo(VfsReadServiceTest.expected(12, size - 50, 50));
    }

    @Test
    void turningStreamingOffDropsBuffersAndRestoresTheUnbufferedPath() throws Exception {
        long size = 8 * MiB;
        googleFile("gs5", size, 13);
        install(drive);
        String h = service.open(mount, drive, "gs5", size).handle();
        for (long off = 0; off < 2 * MiB; off += 256 * 1024) {
            service.read(mount, h, off, 256 * 1024);
        }
        settle();
        service.applySettings(new StreamingSettings(false, 64 * MiB, 256 * MiB, 16 * MiB));
        assertThat((Long) streaming().get("bytesHeld")).isZero();
        int before = provider.calls.get();
        service.read(mount, h, 0, 1000);
        service.read(mount, h, 0, 1000);
        assertThat(provider.calls.get() - before).as("each read goes to the provider again").isEqualTo(2);
        List<String> unused = List.of();
        assertThat(unused).isEmpty();
    }
}
