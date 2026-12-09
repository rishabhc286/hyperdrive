package com.hyperdrive.agent.vfs;

import com.hyperdrive.agent.read.ReadException;

/**
 * Batch 10.5 (ADR 0006): limits of the memory-only read buffer and of sequential read-ahead for
 * mounted reads. Validated bounds; the desktop sends them, the agent enforces them.
 *
 * <p>Defaults, from the Batch 10.5 measurements (~1 s per provider request, ~1.9 MiB/s line), raised in
 * Batch 25 (owner-approved): a 48 MiB read-ahead window is ~25 s of transfer at line rate, so a video
 * whose bitrate is close to the line keeps a cushion through short slowdowns; 128 MiB per open file
 * holds that window plus recently read ranges (players seek back); 384 MiB in total serves ~3 streams.
 * (Batch 10.5 defaults were 16 / 64 / 256 MiB.)
 *
 * @param enabled              false = the Batch 9/10 path exactly (no buffer, no read-ahead)
 * @param bufferBytesPerHandle memory for one open file's buffered ranges
 * @param bufferBytesTotal     memory for all open files together
 * @param readAheadBytes       how far ahead of a sequential reader to fetch; 0 = buffer only
 * @param tailPrefetch         Batch 10.7: fetch the end of a recognized video (MP4 family) once per
 *                             open, within a small fixed cap (off = never)
 */
public record StreamingSettings(boolean enabled, long bufferBytesPerHandle, long bufferBytesTotal, long readAheadBytes,
        boolean tailPrefetch) {

    public StreamingSettings(boolean enabled, long bufferBytesPerHandle, long bufferBytesTotal, long readAheadBytes) {
        this(enabled, bufferBytesPerHandle, bufferBytesTotal, readAheadBytes, true);
    }

    static final long MiB = 1024L * 1024;
    public static final long MIN_PER_HANDLE = 8 * MiB;
    public static final long MAX_PER_HANDLE = 256 * MiB;
    public static final long MIN_TOTAL = 32 * MiB;
    public static final long MAX_TOTAL = 1024 * MiB;
    public static final long MAX_READ_AHEAD = 64 * MiB;
    public static final StreamingSettings DEFAULTS = new StreamingSettings(true, 128 * MiB, 384 * MiB, 48 * MiB, true);

    /** Validates; throws {@code invalid_request} for anything out of bounds or inconsistent. */
    public static StreamingSettings validated(boolean enabled, long perHandle, long total, long readAhead)
            throws ReadException {
        return validated(enabled, perHandle, total, readAhead, true);
    }

    public static StreamingSettings validated(boolean enabled, long perHandle, long total, long readAhead,
            boolean tailPrefetch) throws ReadException {
        if (perHandle < MIN_PER_HANDLE || perHandle > MAX_PER_HANDLE || total < MIN_TOTAL || total > MAX_TOTAL
                || perHandle > total || readAhead < 0 || readAhead > MAX_READ_AHEAD || readAhead > perHandle / 2) {
            throw new ReadException("invalid_request", 400);
        }
        return new StreamingSettings(enabled, perHandle, total, readAhead, tailPrefetch);
    }
}
