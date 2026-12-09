package com.hyperdrive.agent.vfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.ChunkCache;
import com.hyperdrive.agent.read.CredentialRegistry;
import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import com.hyperdrive.agent.read.ReadService;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Batch 10.7 tail prefetch: recognized video types only (from the mount's own listing), known size
 * ≥ 8 MiB, once per open, fixed cap (Google 2 × 512 KiB, Dropbox one 4 MiB chunk), rate limited per
 * file and account, counted, cancelled on close, and off by setting.
 */
class TailPrefetchTest {

    static final long MiB = 1024 * 1024;
    static final Instant MODIFIED = Instant.parse("2026-11-01T10:00:00Z");

    @TempDir
    Path temp;

    private final VfsReadServiceTest.MutableClock clock = new VfsReadServiceTest.MutableClock();
    private final UUID user = UUID.randomUUID();
    private final UUID drive = UUID.randomUUID();
    private final UUID box = UUID.randomUUID();
    private VfsReadServiceTest.Generated provider;
    private VfsReadServiceTest.Meta meta;
    private ChunkCache cache;
    private VfsReadService service;
    private VfsMetadataService listing;
    private MountRegistry.Mount mount;

    @BeforeEach
    void setUp() throws Exception {
        CredentialRegistry credentials = new CredentialRegistry(clock);
        provider = new VfsReadServiceTest.Generated();
        meta = new VfsReadServiceTest.Meta();
        cache = new ChunkCache(temp.resolve("cache"), provider, m -> { });
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        cache.setBudget(1L << 30);
        cache.startSession(user, key, true);
        CredentialBroker broker = new CredentialBroker(credentials, clock);
        service = new VfsReadService(new ReadService(credentials, provider, cache), broker, meta, clock,
                Duration.ofSeconds(10), Duration.ofSeconds(5));
        settings(true);
        MountRegistry mounts = new MountRegistry(clock);
        MountRegistry.Created created = mounts.create(user, "http://127.0.0.1:18080", "hdm_" + "G".repeat(43),
                clock.instant().plusSeconds(900));
        broker.reset(created.generation());
        mount = mounts.current();
        credentials.install(Provider.GOOGLE_DRIVE, drive, VfsReadServiceTest.TOKEN, clock.instant().plusSeconds(3600), null);
        credentials.install(Provider.DROPBOX, box, VfsReadServiceTest.TOKEN, clock.instant().plusSeconds(3600), "777");
        meta.accountList.add(new MetadataSource.Account(drive, "GOOGLE_DRIVE", "ROOT", "ACTIVE"));
        meta.accountList.add(new MetadataSource.Account(box, "DROPBOX", "ROOT", "ACTIVE"));
        listing = new VfsMetadataService(meta, clock, service);
        listing.accounts(mount);
    }

    @AfterEach
    void tearDown() {
        service.shutdown();
        cache.shutdown();
    }

    /** Read-ahead off, so every fetch other than the read itself is the tail prefetch. */
    private void settings(boolean tail) throws Exception {
        service.applySettings(StreamingSettings.validated(true, 64 * MiB, 256 * MiB, 0, tail));
    }

    private void listed(UUID account, String id, String name, long size, long seed) throws Exception {
        boolean dropbox = account.equals(box);
        provider.files.put(id, new VfsReadServiceTest.Generated.File(size, seed, dropbox ? VfsReadServiceTest.REV : null));
        String rev = dropbox ? VfsReadServiceTest.REV : "0Bhead";
        meta.files.put(account + "/" + id, new MetadataSource.FileMeta(id, dropbox ? "DROPBOX" : "GOOGLE_DRIVE", "FILE",
                size, rev, true, MODIFIED));
        meta.listings.merge(account, List.of(new MetadataSource.Entry(id, name, "FILE", size, MODIFIED, null, rev, true)),
                (a, b) -> java.util.stream.Stream.concat(a.stream(), b.stream()).toList());
        listing.list(mount, account, null);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> streaming() {
        return (Map<String, Object>) service.stats().get("streaming");
    }

    private long counter(String name) {
        return ((Number) streaming().get(name)).longValue();
    }

    private void settle() throws Exception {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (counter("readAheadInFlight") > 0 && System.nanoTime() < until) {
            Thread.sleep(10);
        }
    }

    @Test
    void aListedGoogleVideoFetchesItsLastMegabyteOnceAndTheIndexReadIsServedFromMemory() throws Exception {
        long size = 40 * MiB + 123;
        listed(drive, "gv1", "Movie.MP4", size, 3);
        String h = service.open(mount, drive, "gv1", size).handle();
        assertThat(service.read(mount, h, 0, 65536).data()).isEqualTo(VfsReadServiceTest.expected(3, 0, 65536));
        settle();
        assertThat(counter("tailPrefetchRequests")).isEqualTo(1);
        assertThat(counter("tailPrefetchBytes")).as("fixed cap: 2 x 512 KiB").isLessThanOrEqualTo(MiB)
                .isGreaterThan(512 * 1024);
        int calls = provider.calls.get();
        ReadService.ReadResult index = service.read(mount, h, size - 200_000, 200_000);
        assertThat(index.data()).isEqualTo(VfsReadServiceTest.expected(3, size - 200_000, 200_000));
        assertThat(provider.calls.get()).as("the index was already in memory").isEqualTo(calls);
        service.read(mount, h, 65536, 65536);
        settle();
        assertThat(counter("tailPrefetchRequests")).as("once per open").isEqualTo(1);
        service.close(mount, h);
        assertThat(counter("bytesHeld")).isZero();
    }

    @Test
    void onlyRecognizedTypesKnownFromTheListingAndLargeEnoughFilesAndOnlyWhenEnabled() throws Exception {
        listed(drive, "gx1", "clip.mkv", 40 * MiB, 1); // not MP4 family
        listed(drive, "gx2", "notes.bin", 40 * MiB, 2);
        listed(drive, "gx3", "short.mp4", 4 * MiB, 3); // below 8 MiB
        provider.files.put("gx4", new VfsReadServiceTest.Generated.File(40 * MiB, 4, null)); // never listed
        meta.files.put(drive + "/gx4", new MetadataSource.FileMeta("gx4", "GOOGLE_DRIVE", "FILE", 40 * MiB, "0Bhead", true,
                MODIFIED));
        for (String[] f : new String[][] {{"gx1", "40"}, {"gx2", "40"}, {"gx3", "4"}, {"gx4", "40"}}) {
            long size = Long.parseLong(f[1]) * MiB;
            String h = service.open(mount, drive, f[0], size).handle();
            service.read(mount, h, 0, 4096);
            service.close(mount, h);
        }
        settings(false);
        listed(drive, "gx5", "movie.m4v", 40 * MiB, 5);
        String h = service.open(mount, drive, "gx5", 40 * MiB).handle();
        service.read(mount, h, 0, 4096);
        service.close(mount, h);
        settle();
        assertThat(counter("tailPrefetchRequests")).isZero();
        assertThat(streaming()).containsEntry("tailPrefetch", false);
    }

    @Test
    void dropboxFetchesOnlyTheLastMebibyteAndReopensWithinAMinuteAreRateLimited() throws Exception {
        long size = 30 * MiB + 77;
        listed(box, "id:dv1", "trip.mov", size, 9);
        String h1 = service.open(mount, box, "id:dv1", size).handle();
        service.read(mount, h1, 0, 4096);
        settle();
        assertThat(counter("tailPrefetchRequests")).isEqualTo(1);
        // Batch 25: the last 2 x 512 KiB blocks (was the whole last 4 MiB chunk), read from that point.
        assertThat(counter("tailPrefetchBytes")).as("1 MiB at most").isLessThanOrEqualTo(MiB).isPositive();
        service.close(mount, h1);
        String h2 = service.open(mount, box, "id:dv1", size).handle(); // VLC-style reopen
        service.read(mount, h2, 0, 4096);
        settle();
        assertThat(counter("tailPrefetchRequests")).isEqualTo(1);
        assertThat(counter("tailPrefetchRateLimited")).isEqualTo(1);
        // Batch 25: a tail that starts inside its chunk is not a whole chunk, so it is not cached (Batch 7
        // admission unchanged); the reopen reads exactly those bytes again, correct and version-pinned.
        ReadService.ReadResult tail = service.read(mount, h2, size - 1000, 1000);
        assertThat(tail.data()).isEqualTo(VfsReadServiceTest.expected(9, size - 1000, 1000));
        assertThat(tail.cacheBytes()).as("never a partial chunk from the cache").isZero();
        service.close(mount, h2);

        clock.advance(StreamPool.TAIL_PER_FILE.plusSeconds(1));
        listing.list(mount, box, null); // the listing is seen again (metadata reuse lasts 30 s)
        String h3 = service.open(mount, box, "id:dv1", size).handle();
        service.read(mount, h3, 0, 4096);
        settle();
        assertThat(counter("tailPrefetchRequests")).as("allowed again after the per-file minute").isEqualTo(2);
        service.close(mount, h3);
    }
}
