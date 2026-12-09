package com.hyperdrive.agent.read;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Batch 25: the connection warm-up carries no token and no file id, and only runs when the host is idle. */
class ProviderReaderWarmTest {

    record Seen(String method, String uri, String authorization, String dropboxArg, String range) {
    }

    private HttpServer server;
    private final List<Seen> seen = new CopyOnWriteArrayList<>();
    private ProviderReader reader;

    @BeforeEach
    void setUp() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            seen.add(new Seen(ex.getRequestMethod(), ex.getRequestURI().toString(),
                    ex.getRequestHeaders().getFirst("Authorization"), ex.getRequestHeaders().getFirst("Dropbox-API-Arg"),
                    ex.getRequestHeaders().getFirst("Range")));
            byte[] body = "{\"error\":\"unauthorized\"}".getBytes();
            ex.sendResponseHeaders(401, body.length);
            ex.getResponseBody().write(body);
            ex.close();
        });
        server.start();
        URI base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        reader = new ProviderReader(new ProviderEndpoints(base.resolve("/drive/v3"), base.resolve("/2")), Duration.ofSeconds(5),
                Duration.ofSeconds(5), d -> { });
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    private void awaitSeen(int n) throws Exception {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (seen.size() < n && System.nanoTime() < until) {
            Thread.sleep(5);
        }
    }

    @Test
    void warmingSendsNoTokenNoFileIdAndNoRange() throws Exception {
        reader.warm(Provider.GOOGLE_DRIVE);
        reader.warm(Provider.DROPBOX);
        awaitSeen(2 * ProviderReader.WARM_CONNECTIONS);
        assertThat(seen).hasSize(2 * ProviderReader.WARM_CONNECTIONS);
        assertThat(seen).allSatisfy(s -> {
            assertThat(s.authorization()).isNull();
            assertThat(s.dropboxArg()).isNull();
            assertThat(s.range()).isNull();
        });
        assertThat(seen.stream().map(Seen::uri)).containsOnly("/drive/v3/files/warm?alt=media", "/2/files/download");
    }

    @Test
    void warmingRunsOnlyWhenTheHostHasBeenIdle() throws Exception {
        reader.warm(Provider.GOOGLE_DRIVE);
        awaitSeen(ProviderReader.WARM_CONNECTIONS);
        reader.warm(Provider.GOOGLE_DRIVE); // just used: nothing more
        reader.warm(Provider.GOOGLE_DRIVE);
        Thread.sleep(200);
        assertThat(seen).hasSize(ProviderReader.WARM_CONNECTIONS);
        assertThat(reader.warmRequests()).isEqualTo(ProviderReader.WARM_CONNECTIONS);
    }
}
