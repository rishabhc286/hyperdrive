package com.hyperdrive.agent.read;

/**
 * Batch 10.6: bytes of a provider response as they arrive, before the whole range has been received.
 *
 * <p>{@link #available} is called on the fetching thread only after the response headers passed every
 * check of the read (status, exact {@code Content-Range}, expected total size, and for Dropbox the
 * {@code Dropbox-API-Result} revision and size). {@code data[0, available)} is then final: those bytes
 * are exactly the requested range's prefix of the validated version. A later failure of the same
 * response (truncated body, extra bytes, cancellation) fails the read as before; it never changes bytes
 * already reported. A retry delivers a new array. Listeners must be quick and must not modify
 * {@code data}. Nothing here touches the encrypted cache: chunk admission still happens only after the
 * complete chunk and its revision proof (Batch 7 rules unchanged).
 */
@FunctionalInterface
public interface ReadProgress {

    void available(byte[] data, int available);

    /**
     * Batch 10.6: true when an application is reading this range, so a shared chunk fetch that is
     * already delivering validated bytes may finish into the encrypted cache even if every reader left
     * (players close and reopen a file while starting; the next open joins the running fetch). Read-ahead
     * answers false: cancelled read-ahead stops at once.
     */
    default boolean finishForCache() {
        return false;
    }

    /**
     * Batch 25: true when this read starts where an application reads and should not wait for the head of
     * its cache chunk: a miss inside a chunk that isn't being fetched is then read from its own offset
     * (not cached). Only the streaming buffer asks for this; other reads keep the whole-chunk behaviour.
     */
    default boolean fromOffset() {
        return false;
    }
}
