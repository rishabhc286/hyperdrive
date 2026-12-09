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
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Batch 10.7 (ADR 0006 amendment): short-lived sharing of Google stream buffers between open handles
 * of one file. Memory only, dropped with the last handle, keyed per generation/account/file/size/
 * modified time, re-checked on every open, short join window, hard count cap, cleared on teardown.
 */
class SharedGoogleBuffersTest {

    static final long MiB = 1024 * 1024;
    static final Instant MODIFIED = Instant.parse("2026-11-01T10:00:00Z");

    @TempDir
    Path temp;

    private final VfsReadServiceTest.MutableClock clock = new VfsReadServiceTest.MutableClock();
    private final UUID user = UUID.randomUUID();
    private final UUID drive = UUID.randomUUID();
    private final UUID drive2 = UUID.randomUUID();
    private CredentialRegistry credentials;
    private VfsReadServiceTest.Generated provider;
    private VfsReadServiceTest.Meta meta;
    private ChunkCache cache;
    private VfsReadService service;
    private MountRegistry mounts;
    private MountRegistry.Mount mount;

    @BeforeEach
    void setUp() throws Exception {
        credentials = new CredentialRegistry(clock);
        provider = new VfsReadServiceTest.Generated();
        meta = new VfsReadServiceTest.Meta();
        cache = new ChunkCache(temp.resolve("cache"), provider, m -> { });
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        cache.startSession(user, key, true);
        CredentialBroker broker = new CredentialBroker(credentials, clock);
        service = new VfsReadService(new ReadService(credentials, provider, cache), broker, meta, clock,
                Duration.ofSeconds(10), Duration.ofSeconds(5));
        // Read-ahead off: every provider call below is a foreground fetch, so counts are exact.
        service.applySettings(StreamingSettings.validated(true, 64 * MiB, 256 * MiB, 0));
        mounts = new MountRegistry(clock);
        MountRegistry.Created created = mounts.create(user, "http://127.0.0.1:18080", "hdm_" + "G".repeat(43),
                clock.instant().plusSeconds(900));
        broker.reset(created.generation());
        mount = mounts.current();
        for (UUID a : new UUID[] {drive, drive2}) {
            credentials.install(Provider.GOOGLE_DRIVE, a, VfsReadServiceTest.TOKEN, clock.instant().plusSeconds(3600), null);
        }
    }

    @AfterEach
    void tearDown() {
        service.shutdown();
        cache.shutdown();
    }

    private void googleFile(UUID account, String id, long size, long seed, Instant modified) {
        provider.files.put(id, new VfsReadServiceTest.Generated.File(size, seed, null));
        meta.files.put(account + "/" + id, new MetadataSource.FileMeta(id, "GOOGLE_DRIVE", "FILE", size, "0Bhead", true,
                modified));
    }

    private String open(UUID account, String id, long size) throws Exception {
        return service.open(mount, account, id, size).handle();
    }

    private byte[] read(String h, long off, int len) throws Exception {
        return service.read(mount, h, off, len).data();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> shared() {
        return (Map<String, Object>) service.stats().get("sharedGoogleBuffers");
    }

    @SuppressWarnings("unchecked")
    private long bytesHeld() {
        return (Long) ((Map<String, Object>) service.stats().get("streaming")).get("bytesHeld");
    }

    @Test
    void aSecondHandleOfTheSameFileReadsWhatTheFirstFetchedAndTheLastCloseDropsIt() throws Exception {
        googleFile(drive, "gA", 8 * MiB, 3, MODIFIED);
        String h1 = open(drive, "gA", 8 * MiB);
        assertThat(read(h1, 0, 65536)).isEqualTo(VfsReadServiceTest.expected(3, 0, 65536));
        int calls = provider.calls.get();
        String h2 = open(drive, "gA", 8 * MiB);
        assertThat(read(h2, 0, 2048)).isEqualTo(VfsReadServiceTest.expected(3, 0, 2048));
        assertThat(read(h2, 32769, 6)).isEqualTo(VfsReadServiceTest.expected(3, 32769, 6));
        assertThat(provider.calls.get()).as("the reopen waited for nothing").isEqualTo(calls);
        assertThat(shared()).containsEntry("joins", 1L).containsEntry("sharedBuffers", 1);

        service.close(mount, h1); // h2 still uses it
        assertThat(read(h2, 100, 10)).isEqualTo(VfsReadServiceTest.expected(3, 100, 10));
        assertThat(bytesHeld()).isPositive();
        service.close(mount, h2); // last handle: dropped
        assertThat(shared()).containsEntry("sharedBuffers", 0);
        assertThat(bytesHeld()).isZero();

        // A new open after the last close starts fresh (nothing kept between handles' lifetimes).
        String h3 = open(drive, "gA", 8 * MiB);
        read(h3, 0, 10);
        assertThat(provider.calls.get()).isEqualTo(calls + 1);
        service.close(mount, h3);
    }

    @Test
    void sizeOrModifiedTimeMismatchNeverHandsOverTheOldBufferAndUnknownModifiedTimeIsNotShared() throws Exception {
        googleFile(drive, "gB", 4 * MiB, 4, MODIFIED);
        String h1 = open(drive, "gB", 4 * MiB);
        read(h1, 0, 10);
        int calls = provider.calls.get();
        // The file changed at Google (same size, newer modified time): the new open gets its own buffer.
        provider.files.put("gB", new VfsReadServiceTest.Generated.File(4 * MiB, 44, null));
        meta.files.put(drive + "/gB", new MetadataSource.FileMeta("gB", "GOOGLE_DRIVE", "FILE", 4 * MiB, "0Bnew", true,
                MODIFIED.plusSeconds(60)));
        // The open's metadata may be reused for 30 s (ADR 0007); past that the open sees the change.
        clock.advance(RecentMetadata.TTL.plusSeconds(1));
        String h2 = open(drive, "gB", 4 * MiB);
        assertThat(read(h2, 0, 10)).as("new version's bytes, never the old buffer").isEqualTo(
                VfsReadServiceTest.expected(44, 0, 10));
        assertThat(provider.calls.get()).isEqualTo(calls + 1);
        assertThat(shared()).containsEntry("discardedOnMismatch", 1L).containsEntry("joins", 0L);
        service.close(mount, h1);
        service.close(mount, h2);

        googleFile(drive, "gC", MiB, 5, null); // no modified time: never shared
        String a = open(drive, "gC", MiB);
        read(a, 0, 10);
        String b = open(drive, "gC", MiB);
        read(b, 0, 10);
        assertThat(shared()).containsEntry("joins", 0L);
        service.close(mount, a);
        service.close(mount, b);
        assertThat(bytesHeld()).isZero();
    }

    @Test
    void sharingIsPerAccountExpiresQuicklyAndIsCappedInCount() throws Exception {
        googleFile(drive, "gD", MiB, 6, MODIFIED);
        googleFile(drive2, "gD", MiB, 6, MODIFIED); // same id under another account
        String a = open(drive, "gD", MiB);
        read(a, 0, 10);
        String b = open(drive2, "gD", MiB);
        read(b, 0, 10);
        assertThat(shared()).containsEntry("joins", 0L);
        clock.advance(SharedStreams.JOIN_WINDOW.plusSeconds(1));
        String c = open(drive, "gD", MiB);
        read(c, 0, 10);
        assertThat(shared()).as("older than the join window: not joined").containsEntry("joins", 0L);
        for (String h : new String[] {a, b, c}) {
            service.close(mount, h);
        }
        assertThat(bytesHeld()).isZero();

        String[] many = new String[SharedStreams.MAX_SHARED + 3];
        for (int i = 0; i < many.length; i++) {
            googleFile(drive, "gE" + i, MiB, i, MODIFIED);
            many[i] = open(drive, "gE" + i, MiB);
            read(many[i], 0, 10);
        }
        assertThat((Integer) shared().get("sharedBuffers")).isEqualTo(SharedStreams.MAX_SHARED);
        assertThat((Long) shared().get("refusedOverCap")).isEqualTo(3L);
        for (String h : many) {
            service.close(mount, h);
        }
        assertThat(shared()).containsEntry("sharedBuffers", 0);
        assertThat(bytesHeld()).isZero();
    }

    @Test
    void disconnectCredentialLossAndUnmountClearSharedBuffers() throws Exception {
        googleFile(drive, "gF", MiB, 7, MODIFIED);
        googleFile(drive2, "gG", MiB, 8, MODIFIED);
        String a = open(drive, "gF", MiB);
        read(a, 0, 10);
        String b = open(drive2, "gG", MiB);
        read(b, 0, 10);
        assertThat(shared()).containsEntry("sharedBuffers", 2);
        service.credentialsLost(drive2);
        assertThat(shared()).containsEntry("sharedBuffers", 1);
        service.dropAccount(drive); // disconnect
        assertThat(shared()).containsEntry("sharedBuffers", 0);

        String c = open(drive2, "gG", MiB);
        read(c, 0, 10);
        service.dropAll(); // unmount / new mount / logout / agent exit
        assertThat(shared()).containsEntry("sharedBuffers", 0);
        assertThat(bytesHeld()).isZero();
    }

    @Test
    void probeHandlesOpeningInTurnShareWhileAnotherHandleOfTheFileStaysOpenAndTheLastCloseDropsIt() throws Exception {
        googleFile(drive, "gP", 8 * MiB, 9, MODIFIED);
        // Like Windows keeping the first file object open (it never reads after streaming was switched on).
        String longLived = open(drive, "gP", 8 * MiB);
        String probe1 = open(drive, "gP", 8 * MiB);
        assertThat(read(probe1, 0, 2048)).isEqualTo(VfsReadServiceTest.expected(9, 0, 2048));
        service.close(mount, probe1); // its buffer stays idle: another handle of the file is open
        int calls = provider.calls.get();
        String probe2 = open(drive, "gP", 8 * MiB);
        assertThat(read(probe2, 0, 2048)).isEqualTo(VfsReadServiceTest.expected(9, 0, 2048));
        assertThat(provider.calls.get()).as("the next probe found the bytes").isEqualTo(calls);
        assertThat(shared()).containsEntry("joins", 1L);
        service.close(mount, probe2);
        assertThat(bytesHeld()).as("idle, within the join window").isPositive();
        service.close(mount, longLived); // the file's last handle: dropped now
        assertThat(shared()).containsEntry("sharedBuffers", 0);
        assertThat(bytesHeld()).isZero();

        // Idle past the join window: the sweep closes it even though a handle of the file is still open.
        String keep = open(drive, "gP", 8 * MiB);
        String probe3 = open(drive, "gP", 8 * MiB);
        read(probe3, 0, 10);
        service.close(mount, probe3);
        clock.advance(SharedStreams.JOIN_WINDOW.plusSeconds(1));
        long until = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(10);
        while ((Integer) shared().get("sharedBuffers") > 0 && System.nanoTime() < until) {
            Thread.sleep(50);
        }
        assertThat(shared()).containsEntry("sharedBuffers", 0);
        assertThat(bytesHeld()).isZero();
        service.close(mount, keep);
    }

    // --- Batch 25 (ADR 0015): Dropbox handles share too, keyed by the pinned revision ----------------

    private void dropboxFile(UUID account, String id, long size, long seed, String rev) {
        provider.files.put(id, new VfsReadServiceTest.Generated.File(size, seed, rev));
        meta.files.put(account + "/" + id, new MetadataSource.FileMeta(id, "DROPBOX", "FILE", size, rev, true, MODIFIED));
    }

    @Test
    void dropboxHandlesOfOneRevisionShareAndAnotherRevisionNeverGetsTheOldBuffer() throws Exception {
        UUID box = UUID.randomUUID();
        credentials.install(Provider.DROPBOX, box, VfsReadServiceTest.TOKEN, clock.instant().plusSeconds(3600), "777");
        dropboxFile(box, "id:dA", 8 * MiB, 5, "0123456789a");
        long deep = MiB + 5; // inside chunk 0 and not at its head: read from there, not cached
        String h1 = open(box, "id:dA", 8 * MiB);
        assertThat(read(h1, deep, 4096)).isEqualTo(VfsReadServiceTest.expected(5, deep, 4096));
        int calls = provider.calls.get();
        String h2 = open(box, "id:dA", 8 * MiB); // a player's reopen
        assertThat(read(h2, deep, 4096)).isEqualTo(VfsReadServiceTest.expected(5, deep, 4096));
        assertThat(provider.calls.get()).as("the reopen read the shared buffer").isEqualTo(calls);

        // A new revision at Dropbox: a later open must never be handed the old revision's buffer.
        provider.files.put("id:dA", new VfsReadServiceTest.Generated.File(8 * MiB, 55, "0123456789b"));
        meta.files.put(box + "/id:dA", new MetadataSource.FileMeta("id:dA", "DROPBOX", "FILE", 8 * MiB, "0123456789b", true,
                MODIFIED));
        clock.advance(RecentMetadata.TTL.plusSeconds(1));
        String h3 = open(box, "id:dA", 8 * MiB);
        assertThat(read(h3, deep, 4096)).as("the new revision's bytes").isEqualTo(VfsReadServiceTest.expected(55, deep, 4096));
        assertThat(provider.calls.get()).isGreaterThan(calls);
        service.close(mount, h1);
        service.close(mount, h2);
        service.close(mount, h3);
    }

}
