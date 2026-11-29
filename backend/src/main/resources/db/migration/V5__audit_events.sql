-- Batch 11 (SEC-01): minimal, privacy-preserving audit trail of security-relevant events.
--
-- Records who (user / device session ids), what (event type, outcome) and when, plus the request's
-- correlation id. Never names, emails, provider account ids, tokens, IP addresses or file data.
-- No foreign keys on purpose: an event must survive the deletion of the session, account or user
-- it refers to (e.g. Disconnect deletes the account row). Pruned after 180 days by
-- ExpiredAuthDataCleanup.
CREATE TABLE audit_events (
    id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at    timestamptz NOT NULL,
    event_type     varchar(40) NOT NULL CHECK (event_type IN (
                       'SIGN_IN', 'SIGN_OUT', 'SESSION_REVOKED_REPLAY',
                       'ACCOUNT_CONNECTED', 'ACCOUNT_RECONNECTED', 'ACCOUNT_DISCONNECTED',
                       'ACCOUNT_REVOKE_AND_DISCONNECT')),
    user_id        uuid,
    session_id     uuid,
    account_id     uuid,
    provider       varchar(32) CHECK (provider IS NULL OR provider IN ('GOOGLE_DRIVE', 'DROPBOX')),
    outcome        varchar(32) NOT NULL CHECK (outcome ~ '^[a-z_]{1,32}$'),
    correlation_id varchar(64) CHECK (correlation_id IS NULL OR correlation_id ~ '^[A-Za-z0-9-]{1,64}$')
);
CREATE INDEX audit_events_occurred_idx ON audit_events (occurred_at);
CREATE INDEX audit_events_user_idx ON audit_events (user_id, occurred_at);
