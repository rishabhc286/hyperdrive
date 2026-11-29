package com.hyperdrive.agent.vfs;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Shared state of all mounted-read memory buffers (Batch 10.5, ADR 0006): the settings, the global
 * byte budget, read-ahead concurrency limits, per-account back-off and honest counters. Plaintext
 * lives only in the buffers' byte arrays (Java heap); nothing here touches the disk.
 */
final class StreamPool {

    /** Read-ahead requests in flight: per open file, per account, overall (ReadService allows 4/8). */
    static final int MAX_AHEAD_PER_HANDLE = 2;
    static final int MAX_AHEAD_PER_ACCOUNT = 3;
    static final int MAX_AHEAD_GLOBAL = 4;
    /** Back-off after a rate limit / server error on read-ahead (Retry-After wins when longer). */
    static final Duration RATE_LIMIT_BACKOFF = Duration.ofSeconds(30);
    static final Duration SERVER_ERROR_BACKOFF = Duration.ofSeconds(15);
    static final Duration BUSY_BACKOFF = Duration.ofSeconds(1);

    private final Clock clock;
    private volatile StreamingSettings settings = StreamingSettings.DEFAULTS;
    final AtomicLong bytesHeld = new AtomicLong();
    final AtomicInteger aheadInFlight = new AtomicInteger();
    private final Map<UUID, AtomicInteger> aheadPerAccount = new ConcurrentHashMap<>();
    private final Map<UUID, Instant> backoffUntil = new ConcurrentHashMap<>();
    final ExecutorService aheadExecutor;
    final ExecutorService foregroundExecutor;
    // Counters (agent lifetime).
    final AtomicLong bytesRequested = new AtomicLong();
    final AtomicLong bytesFromBuffer = new AtomicLong();
    final AtomicLong readAheadBytesFetched = new AtomicLong();
    final AtomicLong readAheadBytesWasted = new AtomicLong();
    final AtomicLong readAheadRequests = new AtomicLong();
    final AtomicLong readAheadBackoffs = new AtomicLong();
    final AtomicLong unbufferedFallbacks = new AtomicLong();
    /** Batch 10.6: bytes answered while their block was still downloading; foreground too_busy retries. */
    final AtomicLong bytesAnsweredEarly = new AtomicLong();
    final AtomicLong foregroundBusyRetries = new AtomicLong();
    final AtomicLong readAheadDeferrals = new AtomicLong();
    /** Batch 10.7 tail prefetch counters and per-file / per-account rate limits. */
    final AtomicLong tailPrefetchRequests = new AtomicLong();
    final AtomicLong tailPrefetchBytes = new AtomicLong();
    final AtomicLong tailPrefetchBytesWasted = new AtomicLong();
    final AtomicLong tailPrefetchRateLimited = new AtomicLong();
    static final Duration TAIL_PER_FILE = Duration.ofSeconds(60);
    static final int TAIL_PER_ACCOUNT_PER_MINUTE = 6;
    private final Map<String, Instant> tailLast = new ConcurrentHashMap<>();
    private final Map<UUID, java.util.Deque<Instant>> tailPerAccount = new ConcurrentHashMap<>();

    /** One tail prefetch per file per minute and at most 6 per account per minute. */
    synchronized boolean allowTail(UUID account, String fileKey) {
        Instant now = clock.instant();
        Instant last = tailLast.get(fileKey);
        java.util.Deque<Instant> recent = tailPerAccount.computeIfAbsent(account, a -> new java.util.ArrayDeque<>());
        while (!recent.isEmpty() && !recent.peekFirst().isAfter(now.minus(Duration.ofMinutes(1)))) {
            recent.pollFirst();
        }
        if ((last != null && now.isBefore(last.plus(TAIL_PER_FILE))) || recent.size() >= TAIL_PER_ACCOUNT_PER_MINUTE) {
            tailPrefetchRateLimited.incrementAndGet();
            return false;
        }
        tailLast.put(fileKey, now);
        recent.addLast(now);
        if (tailLast.size() > 10_000) {
            tailLast.values().removeIf(t -> t.isBefore(now.minus(TAIL_PER_FILE)));
        }
        return true;
    }

    StreamPool(Clock clock) {
        this.clock = clock;
        this.aheadExecutor = Executors.newFixedThreadPool(MAX_AHEAD_GLOBAL, r -> daemon(r, "agent-read-ahead"));
        this.foregroundExecutor = Executors.newCachedThreadPool(r -> daemon(r, "agent-read-split"));
    }

    private static Thread daemon(Runnable r, String name) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        return t;
    }

    StreamingSettings settings() {
        return settings;
    }

    void settings(StreamingSettings s) {
        settings = s;
    }

    /** Reserves global bytes; false when the total budget would be exceeded. */
    boolean reserve(long bytes) {
        long limit = settings.bufferBytesTotal();
        while (true) {
            long held = bytesHeld.get();
            if (held + bytes > limit) {
                return false;
            }
            if (bytesHeld.compareAndSet(held, held + bytes)) {
                return true;
            }
        }
    }

    void release(long bytes) {
        bytesHeld.addAndGet(-bytes);
    }

    /** Takes one read-ahead slot for the account (global and per-account limits), or false. */
    boolean acquireAhead(UUID account) {
        Instant until = backoffUntil.get(account);
        if (until != null) {
            if (clock.instant().isBefore(until)) {
                return false;
            }
            backoffUntil.remove(account, until);
        }
        AtomicInteger perAccount = aheadPerAccount.computeIfAbsent(account, a -> new AtomicInteger());
        if (aheadInFlight.incrementAndGet() > MAX_AHEAD_GLOBAL) {
            aheadInFlight.decrementAndGet();
            return false;
        }
        if (perAccount.incrementAndGet() > MAX_AHEAD_PER_ACCOUNT) {
            perAccount.decrementAndGet();
            aheadInFlight.decrementAndGet();
            return false;
        }
        return true;
    }

    void releaseAhead(UUID account) {
        aheadInFlight.decrementAndGet();
        AtomicInteger perAccount = aheadPerAccount.get(account);
        if (perAccount != null) {
            perAccount.decrementAndGet();
        }
    }

    /** Read-ahead for this account pauses until the back-off ends (foreground reads are unaffected). */
    void backOff(UUID account, Duration minimum, Duration retryAfter) {
        Duration d = retryAfter != null && retryAfter.compareTo(minimum) > 0 ? retryAfter : minimum;
        backoffUntil.merge(account, clock.instant().plus(d), (a, b) -> a.isAfter(b) ? a : b);
        readAheadBackoffs.incrementAndGet();
    }

    boolean backingOff(UUID account) {
        Instant until = backoffUntil.get(account);
        return until != null && clock.instant().isBefore(until);
    }

    void forget(UUID account) {
        backoffUntil.remove(account);
        tailPerAccount.remove(account);
    }

    void shutdown() {
        aheadExecutor.shutdownNow();
        foregroundExecutor.shutdownNow();
    }

    Map<String, Object> stats() {
        Map<String, Object> out = new LinkedHashMap<>();
        StreamingSettings s = settings;
        out.put("enabled", s.enabled());
        out.put("bufferBytesPerHandle", s.bufferBytesPerHandle());
        out.put("bufferBytesTotal", s.bufferBytesTotal());
        out.put("readAheadBytes", s.readAheadBytes());
        out.put("bytesHeld", bytesHeld.get());
        out.put("bytesRequested", bytesRequested.get());
        out.put("bytesFromBuffer", bytesFromBuffer.get());
        out.put("readAheadBytesFetched", readAheadBytesFetched.get());
        out.put("readAheadBytesWasted", readAheadBytesWasted.get());
        out.put("readAheadRequests", readAheadRequests.get());
        out.put("readAheadInFlight", aheadInFlight.get());
        out.put("readAheadBackoffs", readAheadBackoffs.get());
        out.put("unbufferedFallbacks", unbufferedFallbacks.get());
        out.put("bytesAnsweredEarly", bytesAnsweredEarly.get());
        out.put("foregroundBusyRetries", foregroundBusyRetries.get());
        out.put("readAheadDeferrals", readAheadDeferrals.get());
        out.put("tailPrefetch", s.tailPrefetch());
        out.put("tailPrefetchRequests", tailPrefetchRequests.get());
        out.put("tailPrefetchBytes", tailPrefetchBytes.get());
        out.put("tailPrefetchBytesWasted", tailPrefetchBytesWasted.get());
        out.put("tailPrefetchRateLimited", tailPrefetchRateLimited.get());
        return out;
    }
}
