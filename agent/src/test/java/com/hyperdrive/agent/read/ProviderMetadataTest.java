package com.hyperdrive.agent.read;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Batch 14: provider listing/metadata against local stand-ins for the documented Drive and Dropbox APIs. */
class ProviderMetadataTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String TOKEN = "test-access-token-0123456789";

    record Seen(String method, String path, String query, String authorization, String pathRoot, String body) {
    }

    /** Status, body, optional Retry-After: answered in order, then {@link #fallback}. */
    private final ConcurrentLinkedQueue<Object[]> answers = new ConcurrentLinkedQueue<>();
    private final List<Seen> seen = new CopyOnWriteArrayList<>();
    private volatile Object[] fallback = {200, "{}"};
    private HttpServer server;
    private ProviderMetadata metadata;
    private final List<Duration> slept = new CopyOnWriteArrayList<>();

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::handle);
        server.start();
        URI base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        metadata = new ProviderMetadata(new ProviderEndpoints(base.resolve("/drive/v3"), base.resolve("/content/2"),
                base.resolve("/api/2")), Duration.ofSeconds(2), Duration.ofSeconds(5), slept::add);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private void handle(HttpExchange ex) throws IOException {
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        seen.add(new Seen(ex.getRequestMethod(), ex.getRequestURI().getRawPath(), ex.getRequestURI().getRawQuery(),
                ex.getRequestHeaders().getFirst("Authorization"), ex.getRequestHeaders().getFirst("Dropbox-API-Path-Root"),
                body));
        Object[] a = answers.poll();
        if (a == null) {
            a = fallback;
        }
        byte[] bytes = ((String) a[1]).getBytes(StandardCharsets.UTF_8);
        if (a.length > 2) {
            ex.getResponseHeaders().add((String) a[2], (String) a[3]);
        }
        ex.getResponseHeaders().add("Content-Type", "application/json");
        ex.sendResponseHeaders((int) a[0], bytes.length == 0 ? -1 : bytes.length);
        if (bytes.length > 0) {
            ex.getResponseBody().write(bytes);
        }
        ex.close();
    }

    private static CredentialRegistry.Credential google() {
        return new CredentialRegistry.Credential("hdh_g", CredentialRegistry.Provider.GOOGLE_DRIVE, UUID.randomUUID(), TOKEN,
                Instant.now().plusSeconds(3600), Instant.now().plusSeconds(600), null);
    }

    private static CredentialRegistry.Credential dropbox() {
        return new CredentialRegistry.Credential("hdh_d", CredentialRegistry.Provider.DROPBOX, UUID.randomUUID(), TOKEN,
                Instant.now().plusSeconds(3600), Instant.now().plusSeconds(600), "777");
    }

    private static String query(Seen s, String name) {
        for (String part : s.query().split("&")) {
            String[] kv = part.split("=", 2);
            if (kv[0].equals(name)) {
                return URLDecoder.decode(kv[1], StandardCharsets.UTF_8);
            }
        }
        return null;
    }

    @Test
    void googleListsTheRootChildrenWithTheDocumentedQueryAndMapsKinds() throws Exception {
        answers.add(new Object[] {200, """
                {"nextPageToken":"next-1","files":[
                 {"id":"f1","name":"Folder","mimeType":"application/vnd.google-apps.folder","modifiedTime":"2026-01-01T00:00:00Z"},
                 {"id":"d1","name":"Doc","mimeType":"application/vnd.google-apps.document","size":"99"},
                 {"id":"s1","name":"Link","mimeType":"application/vnd.google-apps.shortcut",
                  "shortcutDetails":{"targetId":"t1","targetMimeType":"text/plain"}},
                 {"id":"b1","name":"a.bin","mimeType":"application/octet-stream","size":"12","headRevisionId":"r1",
                  "md5Checksum":"abc","capabilities":{"canDownload":true}},
                 {"id":"x1","name":"gone","mimeType":"text/plain","trashed":true},
                 {"id":"bad id!","name":"weird","mimeType":"text/plain"}
                ]}"""});
        ProviderMetadata.Page page = metadata.list(google(), null, null, 200);

        Seen s = seen.get(0);
        assertThat(s.method()).isEqualTo("GET");
        assertThat(s.path()).isEqualTo("/drive/v3/files");
        assertThat(s.authorization()).isEqualTo("Bearer " + TOKEN);
        assertThat(query(s, "q")).isEqualTo("'root' in parents and trashed = false");
        assertThat(query(s, "pageSize")).isEqualTo("200");
        assertThat(query(s, "fields")).isEqualTo(ProviderMetadata.GOOGLE_LIST_FIELDS);
        assertThat(query(s, "pageToken")).isNull();
        assertThat(page.continuation()).isEqualTo("next-1");
        assertThat(page.items()).extracting(ProviderMetadata.Entry::id).containsExactly("f1", "d1", "s1", "b1");
        ProviderMetadata.Entry folder = page.items().get(0);
        assertThat(folder.kind()).isEqualTo("FOLDER");
        assertThat(folder.directoryLocator()).isEqualTo("f1");
        assertThat(folder.modifiedAt()).isEqualTo(Instant.parse("2026-01-01T00:00:00Z"));
        ProviderMetadata.Entry doc = page.items().get(1);
        assertThat(doc.kind()).isEqualTo("PROVIDER_DOCUMENT");
        assertThat(doc.sizeBytes()).isNull(); // never a size for native documents
        assertThat(doc.canDownload()).isFalse();
        ProviderMetadata.Entry link = page.items().get(2);
        assertThat(link.kind()).isEqualTo("SHORTCUT");
        assertThat(link.shortcutTargetId()).isEqualTo("t1");
        ProviderMetadata.Entry file = page.items().get(3);
        assertThat(file.kind()).isEqualTo("FILE");
        assertThat(file.sizeBytes()).isEqualTo(12L);
        assertThat(file.canDownload()).isTrue();
        assertThat(file.providerRevision()).isEqualTo("r1");
        assertThat(file.contentHash()).isEqualTo("abc");
        assertThat(file.contentHashAlgorithm()).isEqualTo("md5");
        assertThat(file.toString()).doesNotContain("a.bin");
    }

    @Test
    void googleContinuationAndSubfolderAreSentAndTheLastPageHasNoContinuation() throws Exception {
        answers.add(new Object[] {200, "{\"files\":[]}"});
        ProviderMetadata.Page page = metadata.list(google(), "folderId_1", "tok-2", 50);
        Seen s = seen.get(0);
        assertThat(query(s, "q")).isEqualTo("'folderId_1' in parents and trashed = false");
        assertThat(query(s, "pageToken")).isEqualTo("tok-2");
        assertThat(page.continuation()).isNull();
        assertThat(page.items()).isEmpty();
    }

    @Test
    void googleGetReturnsOneFileAndRejectsTrashOrIdMismatch() throws Exception {
        answers.add(new Object[] {200, "{\"id\":\"b1\",\"name\":\"a\",\"mimeType\":\"text/plain\",\"size\":\"5\"}"});
        assertThat(metadata.get(google(), "b1").sizeBytes()).isEqualTo(5L);
        assertThat(seen.get(0).path()).isEqualTo("/drive/v3/files/b1");

        answers.add(new Object[] {200, "{\"id\":\"b1\",\"name\":\"a\",\"mimeType\":\"text/plain\",\"trashed\":true}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("not_found");
        answers.add(new Object[] {200, "{\"id\":\"other\",\"name\":\"a\",\"mimeType\":\"text/plain\"}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("invalid_provider_response");
    }

    @Test
    void invalidIdsDirectoriesAndContinuationsNeverReachTheProvider() {
        assertThatThrownBy(() -> metadata.list(google(), "../x", null, 10)).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.list(google(), "a' or '1'='1", null, 10)).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.list(google(), null, "has space", 10)).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.list(google(), null, null, 0)).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.get(google(), "id:abc")).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.list(dropbox(), "no-leading-slash", null, 10)).hasMessage("invalid_request");
        assertThatThrownBy(() -> metadata.get(dropbox(), "abc")).hasMessage("invalid_request");
        assertThat(seen).isEmpty();
    }

    @Test
    void dropboxListsWithPathRootThenContinuesWithTheCursor() throws Exception {
        answers.add(new Object[] {200, """
                {"entries":[
                  {".tag":"folder","id":"id:F1","name":"Photos","path_lower":"/photos"},
                  {".tag":"file","id":"id:A1","name":"a.mp4","size":42,"rev":"015a1","content_hash":"h1",
                   "server_modified":"2026-02-02T00:00:00Z"},
                  {".tag":"file","id":"id:L1","name":"link","rev":"015a2","symlink_info":{"target":"/x"}},
                  {".tag":"file","id":"id:P1","name":"paper","rev":"015a3","is_downloadable":false},
                  {".tag":"deleted","name":"old"}
                ],"cursor":"cur-1","has_more":true}"""});
        ProviderMetadata.Page first = metadata.list(dropbox(), null, null, 200);
        Seen s = seen.get(0);
        assertThat(s.method()).isEqualTo("POST");
        assertThat(s.path()).isEqualTo("/api/2/files/list_folder");
        assertThat(s.pathRoot()).isEqualTo("{\".tag\":\"root\",\"root\":\"777\"}");
        JsonNode args = JSON.readTree(s.body());
        assertThat(args.get("path").asString()).isEmpty();
        assertThat(args.get("recursive").asBoolean()).isFalse();
        assertThat(args.get("limit").asInt()).isEqualTo(200);
        assertThat(first.continuation()).isEqualTo("cur-1");
        assertThat(first.items()).extracting(ProviderMetadata.Entry::kind)
                .containsExactly("FOLDER", "FILE", "SHORTCUT", "PROVIDER_DOCUMENT");
        assertThat(first.items().get(0).directoryLocator()).isEqualTo("/photos");
        ProviderMetadata.Entry file = first.items().get(1);
        assertThat(file.sizeBytes()).isEqualTo(42L);
        assertThat(file.providerRevision()).isEqualTo("015a1");
        assertThat(file.contentHashAlgorithm()).isEqualTo("dropbox-content-hash");
        assertThat(first.items().get(2).canDownload()).isFalse();

        answers.add(new Object[] {200, "{\"entries\":[],\"cursor\":\"cur-2\",\"has_more\":false}"});
        ProviderMetadata.Page second = metadata.list(dropbox(), "/photos", "cur-1", 200);
        assertThat(seen.get(1).path()).isEqualTo("/api/2/files/list_folder/continue");
        assertThat(JSON.readTree(seen.get(1).body()).get("cursor").asString()).isEqualTo("cur-1");
        assertThat(second.continuation()).isNull();
    }

    @Test
    void dropboxGetMetadataAndErrorMapping() throws Exception {
        answers.add(new Object[] {200, "{\".tag\":\"file\",\"id\":\"id:A1\",\"name\":\"a\",\"size\":3,\"rev\":\"0123456789a\"}"});
        assertThat(metadata.get(dropbox(), "id:A1").providerRevision()).isEqualTo("0123456789a");
        assertThat(seen.get(0).path()).isEqualTo("/api/2/files/get_metadata");

        answers.add(new Object[] {409, "{\"error\":{\".tag\":\"reset\"}}"});
        assertThatThrownBy(() -> metadata.list(dropbox(), null, "cur", 10)).hasMessage("continuation_expired");
        answers.add(new Object[] {409, "{\"error\":{\".tag\":\"path\",\"path\":{\".tag\":\"not_found\"}}}"});
        assertThatThrownBy(() -> metadata.get(dropbox(), "id:A1")).hasMessage("not_found");
        answers.add(new Object[] {401, "{\"error\":{\".tag\":\"missing_scope\"}}"});
        assertThatThrownBy(() -> metadata.get(dropbox(), "id:A1")).hasMessage("permission_missing");
        answers.add(new Object[] {401, "{\"error\":{\".tag\":\"expired_access_token\"}}"});
        assertThatThrownBy(() -> metadata.get(dropbox(), "id:A1")).hasMessage("credential_rejected");
        answers.add(new Object[] {422, "{}"});
        assertThatThrownBy(() -> metadata.get(dropbox(), "id:A1")).hasMessage("needs_reconnect");
    }

    @Test
    void googleErrorsAreClassifiedWithoutProviderText() {
        answers.add(new Object[] {401, "{\"error\":{\"message\":\"secret detail\"}}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("credential_rejected");
        answers.add(new Object[] {403, "{\"error\":{\"errors\":[{\"reason\":\"insufficientPermissions\"}]}}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("permission_missing");
        answers.add(new Object[] {403, "{\"error\":{\"errors\":[{\"reason\":\"forbidden\"}]}}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("forbidden");
        answers.add(new Object[] {404, "{}"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("not_found");
        answers.add(new Object[] {200, "not json"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("invalid_provider_response");
    }

    @Test
    void rateLimitsAndServerErrorsAreRetriedBoundedThenSucceedOrFail() throws Exception {
        answers.add(new Object[] {429, "{}", "Retry-After", "1"});
        answers.add(new Object[] {503, "{}"});
        answers.add(new Object[] {200, "{\"files\":[]}"});
        assertThat(metadata.list(google(), null, null, 10).items()).isEmpty();
        assertThat(seen).hasSize(3);
        assertThat(slept).containsExactly(Duration.ofSeconds(1), Duration.ofMillis(400));

        seen.clear();
        fallback = new Object[] {503, "{}"};
        assertThatThrownBy(() -> metadata.list(google(), null, null, 10)).hasMessage("unavailable");
        assertThat(seen).hasSize(3); // bounded

        seen.clear();
        answers.add(new Object[] {429, "{}", "Retry-After", "30"}); // too long to wait inside a listing
        assertThatThrownBy(() -> metadata.list(google(), null, null, 10)).hasMessage("rate_limited");
        assertThat(seen).hasSize(1);
    }

    @Test
    void redirectsAreNotFollowed() {
        answers.add(new Object[] {302, "", "Location", "http://127.0.0.1:1/steal"});
        assertThatThrownBy(() -> metadata.get(google(), "b1")).hasMessage("provider_error");
        assertThat(seen).hasSize(1);
        assertThat(Map.of("auth", seen.get(0).authorization())).containsEntry("auth", "Bearer " + TOKEN);
    }
}
