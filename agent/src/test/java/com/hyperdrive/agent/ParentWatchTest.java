package com.hyperdrive.agent;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Batch 17: a stuck agent can't outlive the desktop app. */
class ParentWatchTest {

    @TempDir
    Path temp;

    private final ByteArrayOutputStream err = new ByteArrayOutputStream();
    private final AgentLog log = new AgentLog(new PrintStream(err, true, StandardCharsets.UTF_8), Clock.systemUTC());

    @Test
    void whenTheParentExitsAStopIsRequestedAndAHealthyAgentIsNotHalted() throws Exception {
        CompletableFuture<Object> parent = new CompletableFuture<>();
        List<String> reasons = new CopyOnWriteArrayList<>();
        AtomicBoolean stopped = new AtomicBoolean();
        AtomicInteger halts = new AtomicInteger();
        Thread watch = ParentWatch.start(Optional.of(parent), reason -> {
            reasons.add(reason);
            stopped.set(true); // stops promptly
        }, stopped::get, Duration.ofSeconds(2), halts::incrementAndGet, log);

        Thread.sleep(200);
        assertThat(reasons).isEmpty(); // nothing happens while the parent is alive
        parent.complete(null);
        watch.join(5_000);
        assertThat(reasons).containsExactly("parent_exited");
        assertThat(halts.get()).isZero();
    }

    @Test
    void aStuckAgentIsEndedAfterTheGracePeriod() throws Exception {
        List<String> reasons = new CopyOnWriteArrayList<>();
        AtomicInteger halts = new AtomicInteger();
        long start = System.nanoTime();
        // Already-gone parent (empty) and an agent that never finishes stopping.
        Thread watch = ParentWatch.start(Optional.empty(), reasons::add, () -> false, Duration.ofMillis(500),
                halts::incrementAndGet, log);
        watch.join(5_000);
        assertThat(reasons).containsExactly("parent_exited");
        assertThat(halts.get()).isEqualTo(1);
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)).isGreaterThanOrEqualTo(450);
        assertThat(err.toString(StandardCharsets.UTF_8)).contains("did not stop within");
    }

    @Test
    void aRealParentProcessThatDiesStopsTheAgentEvenWithStdinStillOpen() throws Exception {
        Process parent = SleepingProcess.start();
        try (AgentHarness h = new AgentHarness(Duration.ofSeconds(5))) {
            AtomicInteger halts = new AtomicInteger();
            h.agent.useParentWatch(Duration.ofSeconds(10), halts::incrementAndGet);
            String json = AgentHarness.bootstrapJson(h.secret, temp.resolve("agent"));
            h.send(json.substring(0, json.length() - 1) + ",\"parentPid\":" + parent.pid() + "}");
            assertThat(h.handshake().get("type").asString()).isEqualTo("ready");

            parent.destroyForcibly(); // like a Task Manager kill of the app; stdin of the agent stays open here
            assertThat(h.exitCode()).isZero(); // graceful: the agent wasn't stuck
            assertThat(h.stderr.toString(StandardCharsets.UTF_8)).contains("parent_exited");
            assertThat(halts.get()).isZero();
        } finally {
            parent.destroyForcibly();
        }
    }
}
