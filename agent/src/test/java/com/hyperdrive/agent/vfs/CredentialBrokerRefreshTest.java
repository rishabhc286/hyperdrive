package com.hyperdrive.agent.vfs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.CredentialRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Batch 14: a renewal request says whether the provider rejected the previous token (so the desktop refreshes). */
class CredentialBrokerRefreshTest {

    private final Clock clock = Clock.systemUTC();
    private final CredentialRegistry credentials = new CredentialRegistry(clock);
    private final CredentialBroker broker = new CredentialBroker(credentials, clock);

    @Test
    void aRequestAfterARejectionAsksForARefreshAndAnOrdinaryOneDoesNot() throws Exception {
        broker.reset(1);
        UUID rejected = UUID.randomUUID();
        UUID fresh = UUID.randomUUID();
        String handle = credentials.install(CredentialRegistry.Provider.GOOGLE_DRIVE, rejected, "token-0123456789abcdef",
                Instant.now().plusSeconds(3600), null).handle();

        assertThat(broker.rejected(rejected, handle)).isTrue();
        // Readers now wait for a renewal (they time out here; the requests stay pending).
        for (UUID id : new UUID[] {rejected, fresh}) {
            assertThatThrownBy(() -> broker.credentialFor(1, id, CredentialRegistry.Provider.GOOGLE_DRIVE,
                    Duration.ofMillis(30), new CancelToken())).hasMessage("timeout");
        }

        assertThat(broker.pollRequests(1, Duration.ZERO)).containsExactlyInAnyOrder(
                new CredentialBroker.Request(rejected, true), new CredentialBroker.Request(fresh, false));
        // The plain poll keeps its shape for existing callers.
        broker.reset(2);
        assertThat(broker.poll(2, Duration.ZERO)).isEmpty();
    }
}
