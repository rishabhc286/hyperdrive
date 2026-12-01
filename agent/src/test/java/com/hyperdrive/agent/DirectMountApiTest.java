package com.hyperdrive.agent;

import static org.assertj.core.api.Assertions.assertThat;

import com.hyperdrive.agent.read.ProviderEndpoints;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;

/**
 * Batch 14 (model C): a direct mount carries the desktop's accounts, and the VFS listing and the app's
 * file browser read metadata straight from (local stand-ins for) Google Drive and Dropbox, using
 * credentials the desktop installs. No backend exists in this test.
 */
class DirectMountApiTest {

    @TempDir
    Path temp;

    private static final String GOOGLE_TOKEN = "google-token-abcdefghijklmnop";
    private static final String DROPBOX_TOKEN = "dropbox-token-abcdefghijklmnop";
    private final UUID profile = UUID.randomUUID();
    private final UUID google = UUID.randomUUID();
    private final UUID box = UUID.randomUUID();
    private final List<String> authSeen = new CopyOnWriteArrayList<>();
    private final HttpClient http = HttpClient.newHttpClient();
    private HttpServer providers;
    private AgentHarness agent;
    private int port;

    @BeforeEach
    void start() throws Exception {
        providers = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        providers.createContext("/drive/v3/files", this::googleList);
        providers.createContext("/2/files/list_folder", this::dropboxList);
        providers.start();
        URI base = URI.create("http://127.0.0.1:" + providers.getAddress().getPort());
        agent = new AgentHarness(Duration.ofSeconds(5), new ProviderEndpoints(base.resolve("/drive/v3"), base.resolve("/2")),
                Duration.ofSeconds(5));
        agent.send(AgentHarness.bootstrapJson(agent.secret, temp.resolve("agent")));
        port = agent.handshake().get("port").asInt();
    }

    @AfterEach
    void stop() throws Exception {
        agent.close();
        agent.exitCode();
        providers.stop(0);
    }

    private void googleList(HttpExchange ex) throws IOException {
        String auth = ex.getRequestHeaders().getFirst("Authorization");
        authSeen.add(auth);
        if (!("Bearer " + GOOGLE_TOKEN).equals(auth)) {
            reply(ex, 401, "{}");
            return;
        }
        if (ex.getRequestURI().getRawPath().equals("/drive/v3/files/b1")) {
            reply(ex, 200, "{\"id\":\"b1\",\"name\":\"one.bin\",\"mimeType\":\"application/octet-stream\",\"size\":\"7\"}");
            return;
        }
        reply(ex, 200, """
                {"files":[{"id":"f1","name":"Folder","mimeType":"application/vnd.google-apps.folder"},
                          {"id":"b1","name":"one.bin","mimeType":"application/octet-stream","size":"7",
                           "capabilities":{"canDownload":true}}]}""");
    }

    private void dropboxList(HttpExchange ex) throws IOException {
        authSeen.add(ex.getRequestHeaders().getFirst("Authorization"));
        reply(ex, 200, "{\"entries\":[{\".tag\":\"file\",\"id\":\"id:A1\",\"name\":\"a.txt\",\"size\":1,\"rev\":\"0123456789a\"}],"
                + "\"cursor\":\"c\",\"has_more\":false}");
    }

    private static void reply(HttpExchange ex, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().add("Content-Type", "application/json");
        ex.sendResponseHeaders(status, bytes.length);
        ex.getResponseBody().write(bytes);
        ex.close();
    }

    private List<Map<String, Object>> accounts(UUID... ids) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (UUID id : ids) {
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("id", id.toString());
            a.put("provider", id.equals(box) ? "DROPBOX" : "GOOGLE_DRIVE");
            a.put("rootType", id.equals(box) ? "USER" : null);
            a.put("status", "CONNECTED");
            out.add(a);
        }
        return out;
    }

    private JsonNode mountDirect() throws Exception {
        HttpResponse<byte[]> r = agent.post(port, "/local/v1/vfs/mount",
                Map.of("userId", profile.toString(), "accounts", accounts(google, box)));
        assertThat(r.statusCode()).as(new String(r.body())).isEqualTo(201);
        return AgentHarness.JSON.readTree(r.body());
    }

    private HttpResponse<byte[]> vfs(String path, Object body, String capability) throws Exception {
        HttpRequest r = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).timeout(Duration.ofSeconds(30))
                .header("Authorization", "Bearer " + capability).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(AgentHarness.JSON.writeValueAsString(body))).build();
        return http.send(r, HttpResponse.BodyHandlers.ofByteArray());
    }

    private static JsonNode json(HttpResponse<byte[]> r) {
        return AgentHarness.JSON.readTree(r.body());
    }

    /** Plays Electron main's pump once: poll, then install the account's token for this generation. */
    private CompletableFuture<List<String>> pumpOnce(long generation) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                JsonNode polled = json(agent.post(port, "/local/v1/vfs/credential-requests", Map.of("generation", generation)));
                List<String> ids = new ArrayList<>();
                for (JsonNode req : polled.get("requests")) {
                    String id = req.get("accountId").asString();
                    ids.add(id);
                    boolean dropbox = id.equals(box.toString());
                    Map<String, Object> body = new LinkedHashMap<>();
                    body.put("generation", generation);
                    body.put("provider", dropbox ? "DROPBOX" : "GOOGLE_DRIVE");
                    body.put("accountId", id);
                    body.put("accessToken", dropbox ? DROPBOX_TOKEN : GOOGLE_TOKEN);
                    body.put("providerExpiresAt", Instant.now().plusSeconds(3600).toString());
                    if (dropbox) {
                        body.put("rootNamespaceId", "777");
                    }
                    assertThat(agent.post(port, "/local/v1/vfs/mount/credential", body).statusCode()).isEqualTo(201);
                }
                return ids;
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    @Test
    void directMountListsAccountsAndFoldersFromTheProvidersWithAnOnDemandCredential() throws Exception {
        JsonNode m = mountDirect();
        String cap = m.get("capability").asString();
        long generation = m.get("generation").asLong();

        JsonNode listed = json(vfs("/local/v1/vfs/accounts", Map.of(), cap));
        List<String> ids = new ArrayList<>();
        listed.get("items").forEach(i -> ids.add(i.get("id").asString()));
        assertThat(ids).containsExactly(google.toString(), box.toString());

        CompletableFuture<List<String>> pump = pumpOnce(generation);
        HttpResponse<byte[]> folder = vfs("/local/v1/vfs/list", Map.of("accountId", google.toString()), cap);
        assertThat(folder.statusCode()).as(new String(folder.body())).isEqualTo(200);
        assertThat(pump.get(10, TimeUnit.SECONDS)).containsExactly(google.toString());
        JsonNode items = json(folder).get("items");
        assertThat(items).hasSize(2);
        assertThat(items.get(0).get("kind").asString()).isEqualTo("FOLDER");
        assertThat(items.get(0).get("directoryLocator").asString()).isEqualTo("f1");
        assertThat(items.get(1).get("sizeBytes").asLong()).isEqualTo(7L);
        assertThat(authSeen).containsOnly("Bearer " + GOOGLE_TOKEN);
        assertThat(new String(folder.body())).doesNotContain(GOOGLE_TOKEN, "hdh_");

        // A second listing reuses the installed credential: no new request.
        assertThat(vfs("/local/v1/vfs/list", Map.of("accountId", google.toString(), "directory", "f1"), cap).statusCode())
                .isEqualTo(200);

        HttpResponse<byte[]> unknown = vfs("/local/v1/vfs/list", Map.of("accountId", UUID.randomUUID().toString()), cap);
        assertThat(unknown.statusCode()).isEqualTo(404);
        assertThat(json(unknown).get("code").asString()).isEqualTo("account_not_found");
    }

    @Test
    void accountListCanBeUpdatedWhileMountedAndIsValidatedStrictly() throws Exception {
        JsonNode m = mountDirect();
        String cap = m.get("capability").asString();
        long generation = m.get("generation").asLong();

        assertThat(agent.post(port, "/local/v1/vfs/mount/accounts",
                Map.of("generation", generation, "accounts", accounts(box))).statusCode()).isEqualTo(200);
        assertThat(json(vfs("/local/v1/vfs/accounts", Map.of(), cap)).get("items")).hasSize(1);
        assertThat(agent.post(port, "/local/v1/vfs/mount/accounts",
                Map.of("generation", generation + 5, "accounts", accounts(box))).statusCode()).isEqualTo(404);

        Map<String, Object> bad = new LinkedHashMap<>(accounts(box).get(0));
        bad.put("provider", "ONEDRIVE");
        assertThat(agent.post(port, "/local/v1/vfs/mount/accounts",
                Map.of("generation", generation, "accounts", List.of(bad))).statusCode()).isEqualTo(400);
        Map<String, Object> extra = new LinkedHashMap<>(accounts(box).get(0));
        extra.put("accessToken", "nope");
        assertThat(agent.post(port, "/local/v1/vfs/mount", Map.of("userId", profile.toString(),
                "accounts", List.of(extra))).statusCode()).isEqualTo(400);
        assertThat(agent.post(port, "/local/v1/vfs/mount", Map.of("userId", profile.toString(),
                "accounts", List.of(accounts(box).get(0), accounts(box).get(0)))).statusCode()).isEqualTo(400);

        // A direct mount has no backend grant to renew.
        assertThat(agent.post(port, "/local/v1/vfs/mount/grant", Map.of("generation", generation, "grant",
                "hdm_" + "G".repeat(43), "grantExpiresAt", Instant.now().plusSeconds(600).toString())).statusCode())
                .isEqualTo(400);
    }

    @Test
    void appFileBrowserListsAndReadsMetadataWithADelegatedHandle() throws Exception {
        HttpResponse<byte[]> installed = agent.post(port, "/local/v1/credentials", Map.of("provider", "DROPBOX",
                "accountId", box.toString(), "accessToken", DROPBOX_TOKEN, "providerExpiresAt",
                Instant.now().plusSeconds(3600).toString(), "rootNamespaceId", "777"));
        assertThat(installed.statusCode()).isEqualTo(201);
        String handle = json(installed).get("handle").asString();

        HttpResponse<byte[]> listed = agent.post(port, "/local/v1/files/list", Map.of("handle", handle));
        assertThat(listed.statusCode()).as(new String(listed.body())).isEqualTo(200);
        JsonNode item = json(listed).get("items").get(0);
        assertThat(item.get("providerFileId").asString()).isEqualTo("id:A1");
        assertThat(item.get("providerRevision").asString()).isEqualTo("0123456789a");
        assertThat(item.get("mimeType").isNull()).isTrue();
        assertThat(json(listed).get("continuation").isNull()).isTrue();
        assertThat(new String(listed.body())).doesNotContain(DROPBOX_TOKEN, handle);

        HttpResponse<byte[]> googleHandle = agent.post(port, "/local/v1/credentials", Map.of("provider", "GOOGLE_DRIVE",
                "accountId", google.toString(), "accessToken", GOOGLE_TOKEN, "providerExpiresAt",
                Instant.now().plusSeconds(3600).toString()));
        HttpResponse<byte[]> got = agent.post(port, "/local/v1/files/get",
                Map.of("handle", json(googleHandle).get("handle").asString(), "fileId", "b1"));
        assertThat(got.statusCode()).as(new String(got.body())).isEqualTo(200);
        assertThat(json(got).get("sizeBytes").asLong()).isEqualTo(7L);

        assertThat(agent.post(port, "/local/v1/files/list", Map.of("handle", "hdh_" + "x".repeat(32))).statusCode())
                .isEqualTo(409);
        assertThat(agent.post(port, "/local/v1/files/list", Map.of("handle", handle, "path", "/")).statusCode())
                .isEqualTo(400);
        assertThat(agent.post(port, "/local/v1/files/get", Map.of("handle", handle, "fileId", "../etc")).statusCode())
                .isEqualTo(400);
        // Administration only: the launch secret is required.
        assertThat(agent.postAs(port, "/local/v1/files/list", Map.of("handle", handle), null).statusCode()).isEqualTo(401);
    }
}
