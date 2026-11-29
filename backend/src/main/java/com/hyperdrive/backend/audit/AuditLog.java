package com.hyperdrive.backend.audit;

import com.hyperdrive.backend.web.CorrelationIdFilter;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.jdbc.core.simple.JdbcClient;
import com.hyperdrive.backend.config.ConditionalOnAuthEnabled;
import org.springframework.stereotype.Component;

/**
 * Batch 11 (SEC-01): a minimal audit trail of security-relevant events in {@code audit_events}.
 *
 * <p>Only ids, an event type, an outcome code, the time and the request's correlation id are
 * stored: never names, emails, provider account ids, tokens, IP addresses or file data. Writes run
 * in the caller's transaction when there is one. A failure to write an audit row never changes the
 * outcome of the action itself (it is logged, without values, and swallowed), so auditing can't
 * become a way to block sign-out or disconnect.
 */
@Component
@ConditionalOnAuthEnabled
public class AuditLog {

    public enum Event {
        SIGN_IN, SIGN_OUT, SESSION_REVOKED_REPLAY, ACCOUNT_CONNECTED, ACCOUNT_RECONNECTED, ACCOUNT_DISCONNECTED,
        ACCOUNT_REVOKE_AND_DISCONNECT
    }

    public record Entry(OffsetDateTime occurredAt, Event event, UUID userId, UUID sessionId, UUID accountId,
            String provider, String outcome, String correlationId) {
    }

    private static final Pattern OUTCOME = Pattern.compile("^[a-z_]{1,32}$");
    private static final Pattern CORRELATION = Pattern.compile("^[A-Za-z0-9-]{1,64}$");
    private static final Logger log = LoggerFactory.getLogger(AuditLog.class);

    private final JdbcClient jdbc;
    private final Clock clock;

    public AuditLog(JdbcClient jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public void record(Event event, UUID userId, UUID sessionId, UUID accountId, String provider, String outcome) {
        String safeOutcome = outcome != null && OUTCOME.matcher(outcome).matches() ? outcome : "other";
        String safeProvider = "GOOGLE_DRIVE".equals(provider) || "DROPBOX".equals(provider) ? provider : null;
        String correlation = MDC.get(CorrelationIdFilter.MDC_KEY);
        if (correlation != null && !CORRELATION.matcher(correlation).matches()) {
            correlation = null;
        }
        try {
            jdbc.sql("""
                    INSERT INTO audit_events (occurred_at, event_type, user_id, session_id, account_id, provider, outcome,
                                              correlation_id)
                    VALUES (:at, :type, :user, :session, :account, :provider, :outcome, :correlation)
                    """)
                    .param("at", OffsetDateTime.ofInstant(clock.instant(), ZoneOffset.UTC))
                    .param("type", event.name())
                    .param("user", userId)
                    .param("session", sessionId)
                    .param("account", accountId)
                    .param("provider", safeProvider)
                    .param("outcome", safeOutcome)
                    .param("correlation", correlation)
                    .update();
        } catch (RuntimeException e) {
            log.warn("Audit event {} could not be stored ({})", event, e.getClass().getSimpleName());
        }
    }

    /** Events of one user, newest first (tests and operator diagnostics; no API exposes this). */
    public List<Entry> forUser(UUID userId) {
        return jdbc.sql("""
                SELECT occurred_at, event_type, user_id, session_id, account_id, provider, outcome, correlation_id
                FROM audit_events WHERE user_id = :user ORDER BY occurred_at DESC, id DESC
                """)
                .param("user", userId)
                .query((rs, n) -> new Entry(rs.getObject("occurred_at", OffsetDateTime.class),
                        Event.valueOf(rs.getString("event_type")), rs.getObject("user_id", UUID.class),
                        rs.getObject("session_id", UUID.class), rs.getObject("account_id", UUID.class),
                        rs.getString("provider"), rs.getString("outcome"), rs.getString("correlation_id")))
                .list();
    }
}
