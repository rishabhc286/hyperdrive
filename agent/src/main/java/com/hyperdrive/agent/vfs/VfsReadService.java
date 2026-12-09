package com.hyperdrive.agent.vfs;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.CredentialRegistry;
import com.hyperdrive.agent.read.ReadException;
import com.hyperdrive.agent.read.ReadService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/**
 * Agent-owned read contexts for the mounted drive (Batch 9, ADR 0005).
 *
 * <p>{@link #open} validates the file against the backend (owner-checked, by provider id) and pins
 * what the backend said: provider, size and, for Dropbox, the revision. The VFS gets an opaque,
 * unguessable {@code hdf_} handle; only its SHA-256 is stored. {@link #read} serves at most
 * {@link ReadService#MAX_READ_BYTES} through the existing {@link ReadService} (and so the Batch 7
 * cache under its unchanged rules), obtaining credentials through the {@link CredentialBroker}.
 *
 * <ul>
 *   <li>At most {@link #MAX_OPEN} contexts per mount. No idle expiry; a context ends with
 *       {@link #close}, {@link #dropAll} (unmount, new mount, agent exit) or {@link #dropAccount}
 *       (disconnect). Ending a context cancels its in-flight reads.</li>
 *   <li>Every read re-checks the mount generation and the backend grant's expiry, and is bounded by
 *       {@link #READ_DEADLINE} including any credential wait ({@link #RENEWAL_WAIT}).</li>
 *   <li>Nothing returned contains a token, credential handle, cache path or file name.</li>
 * </ul>
 */
public final class VfsReadService {

    public static final int MAX_OPEN = 256;
    public static final Duration READ_DEADLINE = Duration.ofSeconds(45);
    public static final Duration RENEWAL_WAIT = Duration.ofSeconds(20);
    static final Pattern HANDLE = Pattern.compile("^hdf_[A-Za-z0-9_-]{43}$");
    private static final Pattern DRIVE_ID = Pattern.compile("^[A-Za-z0-9_-]{1,256}$");
    private static final Pattern DROPBOX_ID = Pattern.compile("^id:[A-Za-z0-9_-]{1,256}$");
    private static final Pattern DROPBOX_REVISION = Pattern.compile("^[0-9a-f]{9,64}$");
    private static final Pattern DRIVE_REVISION = Pattern.compile("^[A-Za-z0-9_-]{1,256}$");
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Set<String> COUNTED_FAILURES = Set.of("authorization_expired", "needs_reconnect",
            "content_permission_missing", "permission_missing", "credential_rejected", "forbidden", "not_found",
            "file_changed", "unsupported_file", "unavailable", "backend_unavailable", "timeout", "rate_limited",
            "too_busy", "cancelled", "stale_handle", "too_many_open_files", "truncated_response",
            "invalid_provider_response", "range_not_supported", "provider_error", "credential_expired");

    public record Opened(String handle, long sizeBytes, String consistency, boolean revisionPinned) {
        @Override
        public String toString() {
            return "Opened[sizeBytes=" + sizeBytes + ", consistency=" + consistency + "]";
        }
    }

    private static final class Context {
        final long generation;
        final UUID accountId;
        final CredentialRegistry.Provider provider;
        final String fileId;
        final long size;
        final String revision;
        /** Batch 10.7: the open's modified time (Google buffer sharing re-checks it; null = no sharing). */
        final Instant modifiedAt;
        final Set<CancelToken> inFlight = new CopyOnWriteArraySet<>();
        volatile boolean closed;
        /** Batch 10.5: memory-only buffer of this handle (created on first buffered read). */
        private StreamBuffer stream;
        /** Batch 10.7: this handle's own sequential state, also on a shared buffer. */
        final StreamBuffer.Cursor cursor = new StreamBuffer.Cursor();
        /** Batch 10.7: set when {@link #stream} is shared; the handle releases it instead of closing it. */
        private SharedStreams sharedFrom;
        /** Batch 10.7 tail prefetch: the listing showed an MP4-family video; done at most once per open. */
        volatile boolean tailCandidate;
        volatile boolean tailDone;

        Context(long generation, UUID accountId, CredentialRegistry.Provider provider, String fileId, long size,
                String revision, Instant modifiedAt) {
            this.generation = generation;
            this.accountId = accountId;
            this.provider = provider;
            this.fileId = fileId;
            this.size = size;
            this.revision = revision;
            this.modifiedAt = modifiedAt;
        }

        void end() {
            end(false);
        }

        /** {@code otherHandlesOfFileOpen}: Batch 10.7, another open handle may still reuse a shared buffer. */
        void end(boolean otherHandlesOfFileOpen) {
            closed = true;
            inFlight.forEach(CancelToken::cancel);
            closeStream(otherHandlesOfFileOpen);
        }


        synchronized StreamBuffer stream(java.util.function.Supplier<StreamBuffer> create, SharedStreams shared,
                java.util.function.BooleanSupplier sharing) {
            if (stream == null && !closed) {
                if (shared != null && modifiedAt != null
                        && (provider == CredentialRegistry.Provider.GOOGLE_DRIVE || revision != null) && sharing.getAsBoolean()) {
                    SharedStreams.Acquired a = shared.acquire(
                            new SharedStreams.Key(generation, accountId, fileId, size, modifiedAt, revision), create);
                    stream = a.buffer();
                    sharedFrom = a.shared() ? shared : null;
                } else {
                    stream = create.get();
                }
            }
            return stream;
        }

        synchronized void closeStream() {
            closeStream(false);
        }

        synchronized void closeStream(boolean otherHandlesOfFileOpen) {
            if (stream != null) {
                if (sharedFrom != null) {
                    stream.cancelAheadOf(cursor); // this handle's read-ahead / tail prefetch stops with it
                    sharedFrom.release(stream, otherHandlesOfFileOpen); // the file's last handle closes it
                } else {
                    stream.close();
                }
                stream = null;
                sharedFrom = null;
            }
        }
    }

    /** Buffer block size: 512 KiB (≈ one provider round trip of data at the measured ~1 s per request and
     *  ~2 MiB/s). Batch 25: Dropbox too (was the whole 4 MiB chunk, so a read deep in a chunk waited for
     *  the chunk's head); requests stay aligned to the cache's 4 MiB chunks ({@link #ALIGN}). */
    static final int GOOGLE_UNIT = 512 * 1024;
    static final int DROPBOX_UNIT = 512 * 1024;
    static final int ALIGN = com.hyperdrive.agent.read.ChunkCache.CHUNK_SIZE;
    private final StreamPool pool;

    private final ReadService reads;
    private final CredentialBroker broker;
    private final MetadataSource metadata;
    /** Batch 10.6: metadata a listing or an earlier open just returned (30 s, per mount generation). */
    private final RecentMetadata recent;
    /** Batch 10.7: short-lived sharing of Google stream buffers between open handles of one file. */
    private final SharedStreams shared;
    private volatile boolean shareGoogleBuffers = true;
    private final Clock clock;
    private final Map<String, Context> contexts = new ConcurrentHashMap<>();
    private final ScheduledExecutorService deadlines = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "agent-vfs-read-deadline");
        t.setDaemon(true);
        return t;
    });
    private final AtomicLong opens = new AtomicLong();
    private final AtomicLong readsServed = new AtomicLong();
    private final AtomicLong bytesReturned = new AtomicLong();
    private final AtomicLong providerBytes = new AtomicLong();
    private final AtomicLong cacheBytes = new AtomicLong();
    private final Map<String, AtomicLong> failures = new ConcurrentHashMap<>();
    private volatile String lastError;
    /**
     * UX-L1: the drive card shows a read problem only while it is current: not after a later read
     * succeeded and not after {@link #ISSUE_SHOWN_FOR}. The failure counters themselves are kept.
     */
    static final Duration ISSUE_SHOWN_FOR = Duration.ofMinutes(2);
    private volatile Instant lastErrorAt;
    /** Order of the last failure and the last success (a sequence, so equal timestamps can't tie). */
    private final AtomicLong outcomeSeq = new AtomicLong();
    private volatile long lastErrorSeq;
    private volatile long lastSuccessSeq;
    private volatile java.util.function.Consumer<String> perf = m -> { };
    private final Duration readDeadline;
    private final Duration renewalWait;

    public VfsReadService(ReadService reads, CredentialBroker broker, MetadataSource metadata, Clock clock) {
        this(reads, broker, metadata, clock, READ_DEADLINE, RENEWAL_WAIT);
    }

    /** Tests only: shorter bounds. */
    VfsReadService(ReadService reads, CredentialBroker broker, MetadataSource metadata, Clock clock, Duration readDeadline,
            Duration renewalWait) {
        this.readDeadline = readDeadline;
        this.renewalWait = renewalWait;
        this.pool = new StreamPool(clock);
        this.reads = reads;
        this.broker = broker;
        this.metadata = metadata;
        this.clock = clock;
        this.recent = new RecentMetadata(clock);
        this.shared = new SharedStreams(clock);
        deadlines.scheduleWithFixedDelay(shared::sweep, 5, 5, TimeUnit.SECONDS);
    }

    /** Tests and measurements: turns Google buffer sharing off (default on). */
    void shareGoogleBuffers(boolean on) {
        this.shareGoogleBuffers = on;
    }

    /** Batch 10.7 tail prefetch: only files of at least this size (smaller ones are read whole anyway). */
    static final long TAIL_MIN_SIZE = 8L * 1024 * 1024;
    /** Fixed cap: the last 2 × 512 KiB blocks (≤ 1 MiB) for both (Batch 25: Dropbox was the last 4 MiB chunk). */
    static final int TAIL_BLOCKS_GOOGLE = 2;
    static final int TAIL_BLOCKS_DROPBOX = 2;

    /**
     * Once per open, on its first read: fetch the end of a recognized video (MP4 family, known size) so
     * an index stored at the end is there when the player jumps to it. Off by setting; rate limited per
     * file and account; read-ahead limits apply; cancelled when the handle closes.
     */
    private void maybePrefetchTail(Context context, StreamBuffer sb) {
        if (context.tailDone || !context.tailCandidate || !pool.settings().tailPrefetch()) {
            return;
        }
        context.tailDone = true;
        if (pool.allowTail(context.accountId, context.generation + "/" + context.accountId + "/" + context.fileId)) {
            sb.prefetchTail(context.cursor,
                    context.provider == CredentialRegistry.Provider.DROPBOX ? TAIL_BLOCKS_DROPBOX : TAIL_BLOCKS_GOOGLE);
        }
    }

    /**
     * Batch 25: buffers of files the encrypted cache can hold (Dropbox with its pinned revision, Google with
     * a head revision id) align their requests to the cache's chunks; others keep the 10.7 behaviour.
     */
    static long alignFor(Context context) {
        return context.revision != null ? ALIGN : 0;
    }

    /** Batch 10.7: credentials for an account were cleared or lost: its shared buffers go. */
    public void credentialsLost(UUID accountIdOrNull) {
        if (accountIdOrNull == null) {
            shared.clear();
        } else {
            shared.clearAccount(accountIdOrNull);
        }
    }

    RecentMetadata recentMetadata() {
        return recent;
    }

    /** OpenRead: validates against the backend and pins size, provider and (Dropbox) revision. */
    public Opened open(MountRegistry.Mount mount, UUID accountId, String fileId, long expectedSize) throws ReadException {
        try {
            requireActive(mount);
            if (accountId == null || fileId == null || fileId.length() > 300 || expectedSize < 0
                    || !(DRIVE_ID.matcher(fileId).matches() || DROPBOX_ID.matcher(fileId).matches())) {
                throw new ReadException("invalid_request", 400);
            }
            long t0 = System.nanoTime();
            // Batch 10.6: reuse what this mount's own listing (or an earlier open) returned moments ago;
            // otherwise ask the backend as before. Every check below applies to both alike.
            MetadataSource.FileMeta meta = recent.get(mount.generation(), accountId, fileId);
            boolean reused = meta != null;
            if (meta == null) {
                try {
                    meta = metadata.file(mount, accountId, fileId);
                } catch (MetadataSource.MetadataException e) {
                    throw fromMetadata(e);
                }
                recent.lookups.incrementAndGet();
                recent.fetched(mount.generation(), accountId, meta);
            }
            perf.accept("perf mounted-open metadata=" + (reused ? "recent" : "backend") + " metadataMs="
                    + (System.nanoTime() - t0) / 1_000_000);
            CredentialRegistry.Provider provider = CredentialRegistry.Provider.valueOf(meta.provider());
            boolean dropbox = provider == CredentialRegistry.Provider.DROPBOX;
            if (!meta.id().equals(fileId) || !(dropbox ? DROPBOX_ID : DRIVE_ID).matcher(fileId).matches()) {
                throw new ReadException("invalid_request", 400);
            }
            // Only ordinary, downloadable files with a known size; Dropbox additionally a known revision,
            // so that the handle can be pinned to it. Never invent a size or switch revisions later.
            String rev = meta.providerRevision();
            if (!"FILE".equals(meta.kind()) || !meta.canDownload() || meta.sizeBytes() == null
                    || (dropbox && (rev == null || !DROPBOX_REVISION.matcher(rev).matches()))) {
                throw new ReadException("unsupported_file", 415);
            }
            if (rev != null && !dropbox && !DRIVE_REVISION.matcher(rev).matches()) {
                rev = null; // informational only for Drive (reads aren't revision-pinned)
            }
            if (meta.sizeBytes() != expectedSize) {
                // Windows already shows the listing's size; serving another one would mix versions.
                recent.forget(mount.generation(), accountId, fileId);
                throw new ReadException("file_changed", 409);
            }
            String handle;
            String key;
            Context context = new Context(mount.generation(), accountId, provider, fileId, meta.sizeBytes(), rev,
                    meta.modifiedAt());
            context.tailCandidate = meta.sizeBytes() >= TAIL_MIN_SIZE && recent.tailHint(mount.generation(), accountId, fileId);
            synchronized (this) {
                requireActive(mount);
                long live = contexts.values().stream().filter(c -> c.generation == mount.generation()).count();
                long sameFile = contexts.values().stream().filter(c -> c.generation == mount.generation()
                        && c.accountId.equals(accountId) && c.fileId.equals(fileId) && !c.closed).count();
                perf.accept("perf mounted-open-handles sameFileOpen=" + sameFile);
                if (live >= MAX_OPEN) {
                    throw new ReadException("too_many_open_files", 503);
                }
                byte[] raw = new byte[32];
                RANDOM.nextBytes(raw);
                handle = "hdf_" + Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
                key = hash(handle);
                contexts.put(key, context);
            }
            opens.incrementAndGet();
            reads.warm(provider); // Batch 25: connection ready before the first read (no token, no data)
            return new Opened(handle, meta.sizeBytes(), dropbox ? "dropbox-revision-pinned" : "google-unpinned", dropbox);
        } catch (ReadException e) {
            count(e.code());
            throw e;
        } catch (IllegalArgumentException e) {
            count("invalid_request");
            throw new ReadException("invalid_request", 400);
        }
    }

    /** Read through an open context; bounded by {@link #READ_DEADLINE}. */
    public ReadService.ReadResult read(MountRegistry.Mount mount, String handle, long offset, long length)
            throws ReadException {
        try {
            requireActive(mount);
            Context context = lookup(mount, handle);
            // Validate before any credential wait (ReadService re-validates the same contract).
            if (offset < 0 || length < 1 || length > ReadService.MAX_READ_BYTES || offset > Long.MAX_VALUE - length) {
                throw new ReadException("invalid_request", 400);
            }
            CancelToken cancel = new CancelToken();
            AtomicBoolean timedOut = new AtomicBoolean();
            context.inFlight.add(cancel);
            ScheduledFuture<?> deadline = deadlines.schedule(() -> {
                timedOut.set(true);
                cancel.cancel();
            }, readDeadline.toMillis(), TimeUnit.MILLISECONDS);
            try {
                if (context.closed) {
                    throw new ReadException("cancelled", 409);
                }
                long t0 = System.nanoTime();
                ReadService.ReadResult result;
                long fromBuffer = 0;
                long early = 0;
                if (pool.settings().enabled()) {
                    StreamBuffer sb = context.stream(() -> new StreamBuffer(pool, context.accountId, context.size,
                            context.provider == CredentialRegistry.Provider.DROPBOX ? DROPBOX_UNIT : GOOGLE_UNIT,
                            alignFor(context), new StreamBuffer.Fetcher() {
                                @Override
                                public ReadService.ReadResult fetch(long off, int len, CancelToken token) throws ReadException {
                                    return fetch(off, len, token, null);
                                }

                                @Override
                                public ReadService.ReadResult fetch(long off, int len, CancelToken token,
                                        com.hyperdrive.agent.read.ReadProgress progress) throws ReadException {
                                    return readWithRenewal(mount, context, off, len, token, new AtomicBoolean(), progress);
                                }
                            },
                            (lateProvider, lateCache) -> {
                                // An early answer's fetch finished afterwards: count its bytes now (10.6).
                                providerBytes.addAndGet(lateProvider);
                                cacheBytes.addAndGet(lateCache);
                            }), shared, () -> shareGoogleBuffers);
                    if (sb == null) {
                        throw new ReadException("cancelled", 409);
                    }
                    StreamBuffer.Served served;
                    try {
                        maybePrefetchTail(context, sb);
                        served = sb.read(context.cursor, offset, (int) length, cancel);
                    } catch (ReadException e) {
                        if (cancel.isCancelled() && timedOut.get()) {
                            throw new ReadException("timeout", 504);
                        }
                        throw e;
                    }
                    fromBuffer = served.bufferBytes();
                    early = served.earlyBytes();
                    boolean pinned = context.provider == CredentialRegistry.Provider.DROPBOX && context.revision != null;
                    result = new ReadService.ReadResult(served.data(), served.length(), offset, served.eof(), pinned,
                            context.revision, com.hyperdrive.agent.read.ChunkCache.Outcome.NONE, null, null,
                            served.providerBytes(), served.cacheBytes());
                } else {
                    result = readWithRenewal(mount, context, offset, length, cancel, timedOut, null);
                }
                perf.accept("perf mounted-read provider=" + context.provider + " offset=" + offset + " requested=" + length
                        + " returned=" + result.length() + " providerBytes=" + result.providerBytes() + " cacheBytes="
                        + result.cacheBytes() + " bufferBytes=" + fromBuffer + " earlyBytes=" + early + " totalMs=" + (System.nanoTime() - t0) / 1_000_000);
                if (context.closed || mount.generation() != context.generation) {
                    throw new ReadException("cancelled", 409); // closed while reading: no bytes after close
                }
                readsServed.incrementAndGet();
                lastSuccessSeq = outcomeSeq.incrementAndGet();
                bytesReturned.addAndGet(result.length());
                providerBytes.addAndGet(result.providerBytes());
                cacheBytes.addAndGet(result.cacheBytes());
                return result;
            } finally {
                deadline.cancel(false);
                context.inFlight.remove(cancel);
            }
        } catch (ReadException e) {
            if ("file_changed".equals(e.code()) || "not_found".equals(e.code())) {
                // Another version (or the pinned revision is gone): the next open asks the backend again.
                forgetMetadata(mount, handle);
            }
            count(e.code());
            throw e;
        }
    }

    /** A read saw another version: the next open must ask the backend again. */
    private void forgetMetadata(MountRegistry.Mount mount, String handle) {
        Context c = handle == null || !HANDLE.matcher(handle).matches() ? null : contexts.get(hash(handle));
        if (c != null) {
            recent.forget(c.generation, c.accountId, c.fileId);
        }
    }

    private ReadService.ReadResult readWithRenewal(MountRegistry.Mount mount, Context context, long offset, long length,
            CancelToken cancel, AtomicBoolean timedOut, com.hyperdrive.agent.read.ReadProgress progress) throws ReadException {
        Instant started = clock.instant();
        for (int attempt = 0; ; attempt++) {
            String credential = null;
            try {
                Duration left = readDeadline.minus(Duration.between(started, clock.instant()));
                credential = broker.credentialFor(context.generation, context.accountId, context.provider,
                        left.compareTo(renewalWait) < 0 ? left : renewalWait, cancel);
                return reads.read(new ReadService.ReadRequest(credential, context.fileId, offset, length, context.size,
                        context.revision), cancel, progress);
            } catch (ReadException e) {
                if (cancel.isCancelled()) {
                    throw timedOut.get() ? new ReadException("timeout", 504) : new ReadException("cancelled", 409);
                }
                String code = e.code();
                if (attempt == 0 && (code.equals("unknown_credential") || code.equals("credential_expired"))) {
                    continue; // expired or cleared between lookup and use: the broker requests a new one
                }
                if (attempt == 0 && code.equals("credential_rejected")) {
                    // One renewal for a token the provider refused (it may have been revoked early).
                    // Permission/scope errors are final and never trigger renewal.
                    if (credential != null && broker.rejected(context.accountId, credential)) {
                        continue;
                    }
                }
                throw e;
            }
        }
    }

    /** CloseRead: idempotent for the caller; unknown handles answer false. */
    public boolean close(MountRegistry.Mount mount, String handle) {
        if (handle == null || !HANDLE.matcher(handle).matches()) {
            return false;
        }
        Context context = contexts.get(hash(handle));
        if (context == null || context.generation != mount.generation()) {
            return false;
        }
        contexts.remove(hash(handle), context);
        boolean others = contexts.values().stream().anyMatch(c -> !c.closed && c.generation == context.generation
                && c.accountId.equals(context.accountId) && c.fileId.equals(context.fileId));
        context.end(others);
        if (!others) {
            shared.fileClosed(context.generation, context.accountId, context.fileId);
        }
        return true;
    }

    /** Unmount in progress: cancel every in-flight read of this mount (contexts stay until close). */
    public int cancelInFlight(MountRegistry.Mount mount) {
        reads.cancelOrphanFills(); // Batch 10.6: chunk fills nobody waits for end with the mount
        int n = 0;
        for (Context c : contexts.values()) {
            if (c.generation == mount.generation()) {
                n += c.inFlight.size();
                c.inFlight.forEach(CancelToken::cancel);
            }
        }
        return n;
    }

    /** Unmount, new mount, logout or agent exit: every context ends. */
    public synchronized int dropAll() {
        recent.clear();
        shared.clear();
        reads.cancelOrphanFills();
        int n = contexts.size();
        contexts.values().forEach(Context::end);
        contexts.clear();
        return n;
    }

    /** Disconnect: that account's contexts end. */
    public synchronized int dropAccount(UUID accountId) {
        pool.forget(accountId);
        recent.forgetAccount(accountId);
        reads.cancelOrphanFills();
        shared.clearAccount(accountId);
        int n = 0;
        for (Map.Entry<String, Context> e : contexts.entrySet()) {
            if (e.getValue().accountId.equals(accountId)) {
                contexts.remove(e.getKey(), e.getValue());
                e.getValue().end();
                n++;
            }
        }
        return n;
    }

    /** Batch 10.5: new streaming limits; existing buffers are dropped so they re-form within them. */
    public void applySettings(StreamingSettings settings) {
        pool.settings(settings);
        for (Context c : contexts.values()) {
            c.closeStream();
        }
    }

    public StreamingSettings streamingSettings() {
        return pool.settings();
    }

    public void shutdown() {
        dropAll();
        pool.shutdown();
        deadlines.shutdownNow();
    }

    /** Batch 10.5: timing lines (DEBUG); never ids, names, tokens or bytes. */
    public void perf(java.util.function.Consumer<String> sink) {
        this.perf = sink == null ? m -> { } : sink;
    }

    /** Counters for the desktop (no names, ids, tokens or paths). */
    public Map<String, Object> stats() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("openHandles", contexts.size());
        out.put("opens", opens.get());
        out.put("reads", readsServed.get());
        out.put("bytesReturned", bytesReturned.get());
        out.put("providerBytes", providerBytes.get());
        out.put("cacheBytes", cacheBytes.get());
        Map<String, Long> f = new TreeMap<>();
        failures.forEach((k, v) -> f.put(k, v.get()));
        out.put("failures", f);
        out.put("lastError", lastSuccessSeq > lastErrorSeq ? null : current(lastError, lastErrorAt));
        Map<String, Object> renewals = new LinkedHashMap<>();
        renewals.put("requested", broker.requested.get());
        renewals.put("installed", broker.installed.get());
        renewals.put("failed", broker.failed.get());
        renewals.put("pending", broker.pendingCount());
        renewals.put("lastFailure", current(broker.lastFailure(), broker.lastFailureAt()));
        out.put("renewals", renewals);
        out.put("streaming", pool.stats());
        Map<String, Object> openMetadata = new LinkedHashMap<>();
        openMetadata.put("reused", recent.reused.get());
        openMetadata.put("backendLookups", recent.lookups.get());
        out.put("openMetadata", openMetadata);
        out.put("sharedGoogleBuffers", shared.stats());
        return out;
    }

    private Context lookup(MountRegistry.Mount mount, String handle) throws ReadException {
        if (handle == null || !HANDLE.matcher(handle).matches()) {
            throw new ReadException("stale_handle", 410);
        }
        Context context = contexts.get(hash(handle));
        if (context == null || context.closed || context.generation != mount.generation()) {
            throw new ReadException("stale_handle", 410);
        }
        return context;
    }

    private void requireActive(MountRegistry.Mount mount) throws ReadException {
        // A direct (model C) mount has no backend grant and so no grant expiry: it stays valid until it
        // is unmounted or replaced (checked through its generation). Each read still needs a live
        // provider credential. Batch 14 live defect: this used to dereference the missing expiry.
        if (mount.direct()) {
            return;
        }
        Instant expires = mount.grantExpiresAt();
        if (expires == null || !expires.isAfter(clock.instant())) {
            throw new ReadException("authorization_expired", 401);
        }
    }

    /** A problem worth showing: recent (the caller also checks that nothing succeeded since). */
    private String current(String code, Instant at) {
        if (code == null || at == null) {
            return null;
        }
        return clock.instant().isBefore(at.plus(ISSUE_SHOWN_FOR)) ? code : null;
    }

    private void count(String code) {
        String c = COUNTED_FAILURES.contains(code) ? code : "other";
        failures.computeIfAbsent(c, k -> new AtomicLong()).incrementAndGet();
        lastError = c;
        lastErrorAt = clock.instant();
        lastErrorSeq = outcomeSeq.incrementAndGet();
    }

    private static ReadException fromMetadata(MetadataSource.MetadataException e) {
        return switch (e.code()) {
            case "authorization_lost", "authorization_expired" -> new ReadException("authorization_expired", 401);
            case "needs_reconnect" -> new ReadException("needs_reconnect", 409);
            case "not_found" -> new ReadException("not_found", 404);
            case "forbidden" -> new ReadException("forbidden", 403);
            case "rate_limited" -> new ReadException("rate_limited", 429);
            default -> new ReadException("backend_unavailable", 503);
        };
    }

    static String hash(String handle) {
        try {
            return Base64.getEncoder().encodeToString(
                    MessageDigest.getInstance("SHA-256").digest(handle.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
