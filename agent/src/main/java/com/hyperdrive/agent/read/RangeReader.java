package com.hyperdrive.agent.read;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;

/** Reads {@code [start, endInclusive]} of a provider file (the real adapter, or a deterministic fake in tests). */
public interface RangeReader {

    ProviderReader.Result read(Credential credential, String fileId, long start, long endInclusive, long expectedSize,
            String expectedRevision, CancelToken cancel) throws ReadException;

    /** Batch 10.6: same read, reporting validated bytes as they arrive (readers without it report nothing early). */
    default ProviderReader.Result read(Credential credential, String fileId, long start, long endInclusive,
            long expectedSize, String expectedRevision, CancelToken cancel, ReadProgress progress) throws ReadException {
        return read(credential, fileId, start, endInclusive, expectedSize, expectedRevision, cancel);
    }

    /** Batch 25: get a connection to the provider's content host ready (no token, no file data). Default: nothing. */
    default void warm(CredentialRegistry.Provider provider) {
    }
}
