package com.hyperdrive.agent;

import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/**
 * Batch 17: the agent also watches the desktop process itself, not only its stdin. stdin end-of-stream
 * already stops a healthy agent when the desktop dies (verified live, Batch 11 E3c); this covers an agent
 * that is stuck and no longer reaches that point. When the parent exits, a graceful shutdown is requested
 * at once; if the agent hasn't stopped within {@code grace}, {@code halt} ends the process (production:
 * {@code Runtime.halt}). Nothing is read from the parent; only its exit is observed.
 */
final class ParentWatch {

    static final Duration DEFAULT_GRACE = Duration.ofSeconds(15);

    private ParentWatch() {
    }

    /** The parent's exit as a future; empty when the process is already gone (or the PID is unknown). */
    static Optional<CompletableFuture<?>> exitOf(long pid) {
        return ProcessHandle.of(pid).map(ProcessHandle::onExit);
    }

    /**
     * Starts watching. {@code parentExit} empty = the parent is already gone: stop now. Returns the daemon
     * thread that enforces the grace period (tests join it).
     */
    static Thread start(Optional<CompletableFuture<?>> parentExit, Consumer<String> requestShutdown, BooleanSupplier stopped,
            Duration grace, Runnable halt, AgentLog log) {
        Thread thread = new Thread(() -> {
            if (parentExit.isPresent()) {
                try {
                    parentExit.get().get();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                } catch (Exception e) {
                    // onExit never completes exceptionally in practice; treat it as "gone" to be safe.
                }
            }
            requestShutdown.accept("parent_exited");
            long deadline = System.nanoTime() + grace.toNanos();
            while (!stopped.getAsBoolean() && System.nanoTime() < deadline) {
                try {
                    TimeUnit.MILLISECONDS.sleep(100);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
            if (!stopped.getAsBoolean()) {
                log.error("Agent did not stop within " + grace.toSeconds() + " s after the desktop app exited; ending the process");
                halt.run();
            }
        }, "agent-parent-watch");
        thread.setDaemon(true);
        thread.start();
        return thread;
    }
}
