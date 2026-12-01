package com.hyperdrive.agent.read;

import java.io.IOException;
import java.nio.file.FileStore;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

/**
 * Free space on the cache's volume (Batch 15, ADR 0011 "Low disk space"). Injected so tests can
 * simulate a full disk.
 */
public interface DiskSpace {

    /**
     * Never cache into the last 5 % of the volume, at least 2 GiB and at most 10 GiB (ADR 0011; the
     * 10 GiB cap is the owner's decision of 2026-12-01; the values are estimates, not measured).
     */
    long MIN_RESERVE = 2L * 1024 * 1024 * 1024;
    long MAX_RESERVE = 10L * 1024 * 1024 * 1024;

    /** Usable and total bytes of the volume holding {@code path}, or null when it can't be determined. */
    Volume volume(Path path);

    record Volume(long usableBytes, long totalBytes) {
        public long reserveBytes() {
            return reserveFor(totalBytes);
        }
    }

    static long reserveFor(long totalBytes) {
        return Math.min(MAX_RESERVE, Math.max(MIN_RESERVE, totalBytes / 20));
    }

    /** The real file system: the nearest existing ancestor of {@code path} names the volume. */
    DiskSpace SYSTEM = path -> {
        Path probe = path.toAbsolutePath().normalize();
        while (probe != null && !Files.exists(probe, LinkOption.NOFOLLOW_LINKS)) {
            probe = probe.getParent();
        }
        if (probe == null) {
            return null;
        }
        try {
            FileStore store = Files.getFileStore(probe);
            return new Volume(store.getUsableSpace(), store.getTotalSpace());
        } catch (IOException | SecurityException e) {
            return null;
        }
    };
}
