package com.hyperdrive.agent.read;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;

/**
 * Batch 25 (ADR 0015): proves after the fact that bytes fetched from a provider that cannot pin a read
 * to a version (Google Drive) belonged to an expected version. Admission to the encrypted cache needs a
 * metadata check that <b>started after</b> the chunk's body was completely received and that reports
 * the same head revision and size as the read expected. The file's revision at the open (before the
 * fetch) and at the check (after it) are both the expected one, so the bytes in between were too,
 * unless a newer revision was uploaded and deleted again within that window (documented residual risk).
 */
@FunctionalInterface
public interface VersionConfirmer {

    /**
     * True only when a check started at or after {@code afterNanos} ({@link System#nanoTime()}) reports
     * {@code revision} and {@code size} for the file. Any failure answers false (the chunk is then simply
     * not cached); it never throws.
     */
    boolean confirm(Credential credential, String fileId, String revision, long size, long afterNanos);
}
