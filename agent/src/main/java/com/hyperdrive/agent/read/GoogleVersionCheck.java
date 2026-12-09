package com.hyperdrive.agent.read;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Batch 25: {@link VersionConfirmer} for Google Drive with {@code files.get} (fields incl.
 * {@code headRevisionId} and {@code size}). Checks of one file are coalesced: a check that started after
 * a chunk finished confirms every chunk that finished before it started, so sequential playback costs
 * about one small metadata request per few chunks, never one per read.
 */
public final class GoogleVersionCheck implements VersionConfirmer {

    /** Something that returns the file's current metadata (ProviderMetadata.get in production). */
    @FunctionalInterface
    public interface Lookup {
        ProviderMetadata.Entry get(Credential credential, String fileId) throws ReadException;
    }

    private static final long WAIT_SECONDS = 30;
    private static final int PRUNE_ABOVE = 256;
    private static final long KEEP_NANOS = TimeUnit.SECONDS.toNanos(60);

    private record Check(long startedAt, CompletableFuture<ProviderMetadata.Entry> result) {
    }

    private final Lookup lookup;
    private final Map<String, Check> checks = new ConcurrentHashMap<>();
    final AtomicLong requests = new AtomicLong();

    public GoogleVersionCheck(Lookup lookup) {
        this.lookup = lookup;
    }

    @Override
    public boolean confirm(Credential credential, String fileId, String revision, long size, long afterNanos) {
        if (credential == null || credential.provider() != CredentialRegistry.Provider.GOOGLE_DRIVE || revision == null) {
            return false;
        }
        String key = credential.accountId() + "/" + fileId;
        prune();
        for (int round = 0; round < 4; round++) {
            Check current = checks.get(key);
            if (current != null && current.startedAt - afterNanos >= 0) {
                return matches(await(current), fileId, revision, size); // started after the chunk: covers it
            }
            if (current != null && !current.result.isDone()) {
                await(current); // started before the chunk finished: wait for it, then start a newer one
                continue;
            }
            Check mine = new Check(System.nanoTime(), new CompletableFuture<>());
            boolean installed = current == null ? checks.putIfAbsent(key, mine) == null : checks.replace(key, current, mine);
            if (!installed) {
                continue;
            }
            requests.incrementAndGet();
            try {
                mine.result.complete(lookup.get(credential, fileId));
            } catch (ReadException | RuntimeException e) {
                mine.result.complete(null);
            }
            return matches(await(mine), fileId, revision, size);
        }
        return false;
    }

    private static boolean matches(ProviderMetadata.Entry e, String fileId, String revision, long size) {
        return e != null && fileId.equals(e.id()) && revision.equals(e.providerRevision()) && e.sizeBytes() != null
                && e.sizeBytes() == size && e.canDownload();
    }

    private static ProviderMetadata.Entry await(Check c) {
        try {
            return c.result.get(WAIT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (ExecutionException | TimeoutException e) {
            return null;
        }
    }

    private void prune() {
        if (checks.size() > PRUNE_ABOVE) {
            long now = System.nanoTime();
            checks.entrySet().removeIf(e -> e.getValue().result.isDone() && now - e.getValue().startedAt > KEEP_NANOS);
        }
    }
}
