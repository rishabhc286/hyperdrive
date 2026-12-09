package com.hyperdrive.agent.vfs;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

/**
 * Batch 10.7 (ADR 0006 amendment): short-lived sharing of one memory-only stream buffer between the
 * open read handles of the same Google Drive file. Batch 25 (ADR 0015): Dropbox files too, keyed by their
 * pinned revision (a Dropbox read deep in a chunk is no longer cached, so a reopen would fetch it again). Players open a file several times while starting
 * (VLC: 5×); without sharing, every new handle starts with an empty buffer and waits for Google again.
 *
 * <p>This is <b>sharing for open handles, not version-safe caching</b>:
 * <ul>
 *   <li>Memory only. A buffer is dropped when the last open handle of that file closes. A buffer no
 *       handle reads from any more is kept only while another handle of the same file is still open
 *       and only until its join window ends (players open and close probe handles in turn while one
 *       handle stays open); then a sweep closes it.</li>
 *   <li>Keyed by mount generation (and so the user's grant), account, provider file id, size and
 *       modified time, and (Batch 25) revision. Without a modified time nothing is shared; a Dropbox file only
 *       with its revision. Every open re-checks size and
 *       modified time against its own metadata: on a mismatch the existing buffer is never given to
 *       the new handle (it stays only with the handles already using it) and a fresh one is made.</li>
 *   <li>Short expiry: a buffer older than {@link #JOIN_WINDOW} is not joined by new opens.</li>
 *   <li>Hard caps: at most {@link #MAX_SHARED} shared buffers; each stays within the per-file and total
 *       byte limits of the stream pool (a shared buffer counts once).</li>
 *   <li>Cleared on logout, disconnect, unmount, new mount, agent restart and credential loss.</li>
 * </ul>
 */
final class SharedStreams {

    static final Duration JOIN_WINDOW = Duration.ofSeconds(60);
    static final int MAX_SHARED = 32;

    /** Batch 25: {@code revision} (Dropbox rev, Google head revision id; may be null for Google) is part of the identity. */
    record Key(long generation, UUID accountId, String fileId, long size, Instant modifiedAt, String revision) {
        @Override
        public String toString() {
            return "Key[generation=" + generation + "]"; // never ids
        }
    }

    private static final class Entry {
        final Key key;
        final StreamBuffer buffer;
        final Instant created;
        int refs;
        boolean joinable = true;
        /** No reader left, kept for the join window because another handle of the file is open. */
        boolean idle;

        Entry(Key key, StreamBuffer buffer, Instant created) {
            this.key = key;
            this.buffer = buffer;
            this.created = created;
        }
    }

    private final Clock clock;
    /** Joinable entries by file identity (generation, account, file id); at most one each. */
    private final Map<String, Entry> byFile = new HashMap<>();
    /** Every live shared buffer (joinable or not) by identity, for release and clearing. */
    private final Map<StreamBuffer, Entry> live = new HashMap<>();
    final AtomicLong joins = new AtomicLong();
    final AtomicLong created = new AtomicLong();
    final AtomicLong discardedOnMismatch = new AtomicLong();
    final AtomicLong refusedOverCap = new AtomicLong();

    SharedStreams(Clock clock) {
        this.clock = clock;
    }

    private static String fileKey(Key k) {
        return k.generation + "/" + k.accountId + "/" + k.fileId;
    }

    /**
     * A buffer for a new handle: the joinable one for exactly this key, or a new shared one, or (over
     * the cap) a private one the caller owns alone ({@code shared=false}).
     */
    synchronized Acquired acquire(Key key, Supplier<StreamBuffer> create) {
        Entry e = byFile.get(fileKey(key));
        Instant now = clock.instant();
        if (e != null) {
            boolean sameVersion = e.key.equals(key);
            boolean fresh = now.isBefore(e.created.plus(JOIN_WINDOW));
            if (sameVersion && fresh && e.joinable) {
                e.refs++;
                e.idle = false;
                joins.incrementAndGet();
                return new Acquired(e.buffer, true, true);
            }
            if (!sameVersion) {
                discardedOnMismatch.incrementAndGet();
            }
            e.joinable = false; // stays with its current handles only
            byFile.remove(fileKey(key), e);
            if (e.refs <= 0) {
                closeEntry(e);
            }
        }
        if (live.size() >= MAX_SHARED) {
            refusedOverCap.incrementAndGet();
            return new Acquired(create.get(), false, false);
        }
        Entry fresh = new Entry(key, create.get(), now);
        fresh.refs = 1;
        byFile.put(fileKey(key), fresh);
        live.put(fresh.buffer, fresh);
        created.incrementAndGet();
        return new Acquired(fresh.buffer, true, false);
    }

    record Acquired(StreamBuffer buffer, boolean shared, boolean joined) {
    }

    /**
     * A handle stops using a shared buffer. With no reader left it is closed, unless another handle of
     * the same file is still open and the join window hasn't ended (then it waits idle for a reopen).
     */
    synchronized void release(StreamBuffer buffer, boolean otherHandlesOfFileOpen) {
        Entry e = live.get(buffer);
        if (e == null) {
            buffer.close();
            return;
        }
        if (--e.refs <= 0) {
            if (otherHandlesOfFileOpen && e.joinable && clock.instant().isBefore(e.created.plus(JOIN_WINDOW))) {
                e.idle = true;
            } else {
                closeEntry(e);
            }
        }
    }

    /** The last open handle of a file closed: an idle buffer of it goes now. */
    synchronized void fileClosed(long generation, UUID accountId, String fileId) {
        closeWhere(e -> e.refs <= 0 && e.key.generation == generation && e.key.accountId.equals(accountId)
                && e.key.fileId.equals(fileId));
    }

    /** Periodic: idle buffers past their join window are closed. */
    synchronized void sweep() {
        Instant now = clock.instant();
        closeWhere(e -> e.refs <= 0 && !now.isBefore(e.created.plus(JOIN_WINDOW)));
    }

    private void closeEntry(Entry e) {
        live.remove(e.buffer);
        byFile.remove(fileKey(e.key), e);
        e.buffer.close();
    }

    /** Unmount, new mount, logout, agent exit: every shared buffer goes. */
    synchronized void clear() {
        closeWhere(e -> true);
    }

    /** Disconnect or credential loss for one account. */
    synchronized void clearAccount(UUID accountId) {
        closeWhere(e -> e.key.accountId.equals(accountId));
    }

    private void closeWhere(java.util.function.Predicate<Entry> which) {
        List<Entry> gone = new ArrayList<>();
        for (Entry e : live.values()) {
            if (which.test(e)) {
                gone.add(e);
            }
        }
        for (Entry e : gone) {
            closeEntry(e);
        }
    }

    synchronized int size() {
        return live.size();
    }

    Map<String, Object> stats() {
        Map<String, Object> out = new java.util.LinkedHashMap<>();
        out.put("sharedBuffers", size());
        out.put("created", created.get());
        out.put("joins", joins.get());
        out.put("discardedOnMismatch", discardedOnMismatch.get());
        out.put("refusedOverCap", refusedOverCap.get());
        return out;
    }
}
