package com.hyperdrive.agent.read;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;
import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** Batch 25 (ADR 0015): the after-the-fact Google version check behind Google chunk caching. */
class GoogleVersionCheckTest {

    private final Credential drive = ChunkCacheTest.credential(Provider.GOOGLE_DRIVE, UUID.randomUUID());
    private final AtomicInteger lookups = new AtomicInteger();
    private final AtomicReference<String> head = new AtomicReference<>("headRev1");
    private volatile CountDownLatch gate;

    private ProviderMetadata.Entry entry(String id) throws ReadException {
        lookups.incrementAndGet();
        CountDownLatch g = gate;
        if (g != null) {
            try {
                g.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                throw new ReadException("cancelled", 409);
            }
        }
        return new ProviderMetadata.Entry(id, "n", "FILE", "video/mp4", 100L, Instant.now(), true, null, head.get(), null,
                null, null, null);
    }

    @Test
    void confirmsOnlyTheSameRevisionAndSize() {
        GoogleVersionCheck check = new GoogleVersionCheck((c, id) -> entry(id));
        assertThat(check.confirm(drive, "f1", "headRev1", 100, System.nanoTime())).isTrue();
        assertThat(check.confirm(drive, "f1", "headRev1", 101, System.nanoTime())).isFalse();
        head.set("headRev2");
        assertThat(check.confirm(drive, "f1", "headRev1", 100, System.nanoTime())).isFalse();
    }

    @Test
    void failuresAndOtherProvidersAnswerFalse() {
        GoogleVersionCheck failing = new GoogleVersionCheck((c, id) -> {
            throw new ReadException("unavailable", 502);
        });
        assertThat(failing.confirm(drive, "f1", "headRev1", 100, System.nanoTime())).isFalse();
        GoogleVersionCheck check = new GoogleVersionCheck((c, id) -> entry(id));
        Credential box = ChunkCacheTest.credential(Provider.DROPBOX, UUID.randomUUID());
        assertThat(check.confirm(box, "f1", "headRev1", 100, System.nanoTime())).isFalse();
        assertThat(check.confirm(drive, "f1", null, 100, System.nanoTime())).isFalse();
        assertThat(lookups).hasValue(0);
    }

    @Test
    void aCheckThatStartedAfterAChunkArrivedCoversItAndOneThatStartedBeforeDoesNot() throws Exception {
        GoogleVersionCheck check = new GoogleVersionCheck((c, id) -> entry(id));
        long early = System.nanoTime();
        Thread.sleep(2);
        assertThat(check.confirm(drive, "f1", "headRev1", 100, System.nanoTime())).isTrue(); // check #1
        assertThat(lookups).hasValue(1);
        // A chunk that arrived before check #1 started is covered by it: no new request.
        assertThat(check.confirm(drive, "f1", "headRev1", 100, early)).isTrue();
        assertThat(lookups).hasValue(1);
        // A chunk that arrived after check #1 started needs a newer check.
        Thread.sleep(2);
        assertThat(check.confirm(drive, "f1", "headRev1", 100, System.nanoTime())).isTrue();
        assertThat(lookups).hasValue(2);
    }

    @Test
    void chunksWaitingTogetherShareOneLaterCheck() throws Exception {
        GoogleVersionCheck check = new GoogleVersionCheck((c, id) -> entry(id));
        gate = new CountDownLatch(1);
        long arrivedBeforeAll = System.nanoTime();
        CompletableFuture<Boolean> a = CompletableFuture.supplyAsync(() -> check.confirm(drive, "f1", "headRev1", 100, arrivedBeforeAll));
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (lookups.get() == 0 && System.nanoTime() < until) {
            Thread.sleep(2);
        }
        CompletableFuture<Boolean> b = CompletableFuture.supplyAsync(() -> check.confirm(drive, "f1", "headRev1", 100, arrivedBeforeAll));
        Thread.sleep(50);
        gate.countDown();
        assertThat(a.get(5, TimeUnit.SECONDS)).isTrue();
        assertThat(b.get(5, TimeUnit.SECONDS)).isTrue();
        assertThat(lookups).hasValue(1);
    }
}
