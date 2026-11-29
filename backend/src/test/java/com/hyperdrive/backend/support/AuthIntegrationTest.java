package com.hyperdrive.backend.support;

import java.time.Clock;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Base for tests that need the auth profile: a real PostgreSQL 18 (Testcontainers, same major as
 * compose.yaml), Flyway migrations, and a fake OIDC provider standing in for Google.
 * Skipped (not failed) when Docker is unavailable; the build output then shows them as skipped.
 */
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("auth")
@Import(AuthIntegrationTest.TestClockConfig.class)
public abstract class AuthIntegrationTest {

    public static final String CLIENT_ID = "test-client-id.apps.googleusercontent.com";
    /** MockMvc requests default to http://localhost; the redirect URI must match it exactly. */
    public static final String PUBLIC_BASE_URL = "http://localhost";
    /** Test-only key: 32 bytes of 0x01, base64. */
    public static final String TEST_CREDENTIAL_KEY = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

    /**
     * Batch 12: CI provides PostgreSQL as a workflow service container and sets
     * {@code HYPERDRIVE_TEST_DB_URL} (+ {@code _USER}, optional {@code _PASSWORD}); locally the tests start
     * their own Testcontainers PostgreSQL as before. Either way one fresh database serves the whole run.
     */
    private static final String EXTERNAL_DB_URL = System.getenv("HYPERDRIVE_TEST_DB_URL");
    private static final PostgreSQLContainer POSTGRES =
            EXTERNAL_DB_URL == null || EXTERNAL_DB_URL.isBlank() ? new PostgreSQLContainer("postgres:18-alpine") : null;
    protected static FakeOidcProvider google;
    protected static FakeDropbox dropbox;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        if (POSTGRES != null && !POSTGRES.isRunning()) {
            POSTGRES.start();
        }
        if (google == null) {
            google = new FakeOidcProvider(CLIENT_ID);
        }
        if (dropbox == null) {
            dropbox = new FakeDropbox();
        }
        if (POSTGRES != null) {
            registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
            registry.add("spring.datasource.username", POSTGRES::getUsername);
            registry.add("spring.datasource.password", POSTGRES::getPassword);
        } else {
            registry.add("spring.datasource.url", () -> EXTERNAL_DB_URL);
            registry.add("spring.datasource.username", () -> System.getenv("HYPERDRIVE_TEST_DB_USER"));
            String password = System.getenv("HYPERDRIVE_TEST_DB_PASSWORD");
            registry.add("spring.datasource.password", () -> password == null ? "" : password);
        }
        registry.add("GOOGLE_CLIENT_ID", () -> CLIENT_ID);
        registry.add("GOOGLE_CLIENT_SECRET", () -> "test-client-secret");
        registry.add("HYPERDRIVE_PUBLIC_BASE_URL", () -> PUBLIC_BASE_URL);
        // Point the "google" registration at the fake provider via standard OIDC discovery.
        registry.add("spring.security.oauth2.client.provider.google.issuer-uri", google::issuer);
        registry.add("hyperdrive.rate-limit.enabled", () -> "false");
        // Storage: a fixed test-only AES key (never used outside tests), the fake Drive API, fast retries.
        registry.add("HYPERDRIVE_CREDENTIAL_KEY", () -> TEST_CREDENTIAL_KEY);
        registry.add("hyperdrive.storage.drive-api-base-url", google::driveApiBaseUrl);
        registry.add("hyperdrive.storage.retry-base-delay", () -> "1ms");
        registry.add("hyperdrive.storage.max-retry-delay", () -> "50ms");
        // Dropbox app pointed at the fake (endpoint overrides exist only for tests).
        registry.add("DROPBOX_APP_KEY", () -> FakeDropbox.APP_KEY);
        registry.add("DROPBOX_APP_SECRET", () -> FakeDropbox.APP_SECRET);
        registry.add("hyperdrive.storage.dropbox.authorization-uri", () -> dropbox.baseUrl() + "/oauth2/authorize");
        registry.add("hyperdrive.storage.dropbox.token-uri", () -> dropbox.baseUrl() + "/oauth2/token");
        registry.add("hyperdrive.storage.dropbox.api-base-url", () -> dropbox.baseUrl() + "/2");
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class TestClockConfig {
        @Bean
        @Primary
        MutableClock testClock() {
            return new MutableClock();
        }
    }

    @Autowired
    protected MockMvc mvc;
    @Autowired
    protected JdbcClient jdbc;
    @Autowired
    protected Clock clock;

    protected MutableClock mutableClock() {
        return (MutableClock) clock;
    }

    @BeforeEach
    void resetState() {
        jdbc.sql("TRUNCATE users, login_transactions CASCADE").update();
        mutableClock().reset();
        google.resetDrive();
        dropbox.reset();
    }

    protected long count(String table) {
        return jdbc.sql("SELECT count(*) FROM " + table).query(Long.class).single();
    }
}
