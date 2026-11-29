package com.hyperdrive.backend.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.hyperdrive.backend.support.FakeDropbox;
import com.hyperdrive.backend.support.StorageIntegrationTest;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;

/**
 * Batch 11 (SEC-01): security-relevant events leave an audit row with ids, type, outcome and the
 * request's correlation id only, and the row survives the deletion of what it refers to.
 */
class AuditEventsTest extends StorageIntegrationTest {

    private static final FakeDropbox.Account BOX = new FakeDropbox.Account("dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc",
            "Audit Owner", "audit.owner@example.com", true, "user", "3235641", null, FakeDropbox.SCOPES_WITH_CONTENT, true);

    @Autowired
    AuditLog audit;

    @Autowired
    com.hyperdrive.backend.auth.ExpiredAuthDataCleanup cleanup;

    private UUID userOf(String accessToken) {
        return jdbc.sql("""
                SELECT s.user_id FROM access_tokens a JOIN device_sessions s ON s.id = a.session_id
                WHERE a.token_hash = :h
                """).param("h", com.hyperdrive.backend.auth.SecureTokens.hash(accessToken)).query(UUID.class).single();
    }

    @Test
    void signInConnectDisconnectAndSignOutAreAuditedWithIdsOnly() throws Exception {
        String token = onboardedUser("login-audit-1", "auditor");
        UUID user = userOf(token);
        UUID account = storage.connectDropbox(token, dropbox, BOX);
        int status = mvc.perform(delete("/api/v1/accounts/" + account).header("Authorization", "Bearer " + token)
                .header("X-Correlation-Id", "audit-test-0001")).andReturn().getResponse().getStatus();
        assertThat(status).isEqualTo(204);
        assertThat(mvc.perform(post("/api/v1/auth/logout").header("Authorization", "Bearer " + token)).andReturn()
                .getResponse().getStatus()).isEqualTo(204);

        List<AuditLog.Entry> events = audit.forUser(user);
        assertThat(events).extracting(AuditLog.Entry::event).containsExactly(AuditLog.Event.SIGN_OUT,
                AuditLog.Event.ACCOUNT_DISCONNECTED, AuditLog.Event.ACCOUNT_CONNECTED, AuditLog.Event.SIGN_IN);
        AuditLog.Entry disconnect = events.get(1);
        assertThat(disconnect.accountId()).isEqualTo(account);
        assertThat(disconnect.provider()).isEqualTo("DROPBOX");
        assertThat(disconnect.sessionId()).as("the device session that asked").isNotNull()
                .isEqualTo(events.get(3).sessionId());
        assertThat(disconnect.correlationId()).isEqualTo("audit-test-0001");
        assertThat(disconnect.outcome()).isEqualTo("removed");
        assertThat(count("connected_accounts")).as("the account row is gone, its audit row stays").isZero();

        // Nothing personal or secret in the table.
        String dump = String.join("|", jdbc.sql("SELECT t::text FROM audit_events t").query(String.class).list());
        assertThat(dump).doesNotContain("@", "Audit Owner", "dbid:", "hda_", "hdr_", "sl.fake", "auditor");
    }

    @Test
    void aRefreshTokenReplayIsAuditedAndOldEventsArePrunedAfter180Days() throws Exception {
        var signedIn = login.signIn("login-audit-2", "replay.audit@login.example");
        UUID user = userOf(signedIn.accessToken());
        String body = "{\"refreshToken\":\"" + signedIn.refreshToken() + "\"}";
        mvc.perform(post("/api/v1/auth/refresh").contentType(MediaType.APPLICATION_JSON).content(body)).andReturn();
        assertThat(mvc.perform(post("/api/v1/auth/refresh").contentType(MediaType.APPLICATION_JSON).content(body))
                .andReturn().getResponse().getStatus()).isEqualTo(401);
        assertThat(audit.forUser(user)).extracting(AuditLog.Entry::event)
                .containsExactly(AuditLog.Event.SESSION_REVOKED_REPLAY, AuditLog.Event.SIGN_IN);

        mutableClock().advance(Duration.ofDays(181));
        cleanup.purge();
        assertThat(audit.forUser(user)).isEmpty();
    }
}
