package com.hyperdrive.agent.read;

import com.hyperdrive.agent.read.CredentialRegistry.Credential;
import com.hyperdrive.agent.read.CredentialRegistry.Provider;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Batch 14 (model C, ADR 0009/0010): read-only folder listings and file metadata straight from
 * Google Drive and Dropbox, with an access token the desktop obtained on this PC. Ported from the
 * backend's {@code GoogleDriveBrowser} / {@code DropboxBrowser} (same endpoints, fields and mapping);
 * the backend is no longer involved.
 *
 * <ul>
 *   <li>Google Drive v3 {@code files.list} (direct children, not trashed, "My Drive" only) and
 *       {@code files.get}; the account root is Drive's documented {@code root} alias.</li>
 *   <li>Dropbox {@code files/list_folder}, {@code files/list_folder/continue} and
 *       {@code files/get_metadata}, always with {@code Dropbox-API-Path-Root} for the account's root
 *       namespace.</li>
 * </ul>
 * Redirects are never followed, bodies are size-bounded, and errors are stable codes: never provider
 * body text, tokens, names or paths.
 */
public final class ProviderMetadata {

    /** One normalized entry. Nothing is invented: unknown values are null. Names are never logged. */
    public record Entry(String id, String name, String kind, String mimeType, Long sizeBytes, Instant modifiedAt,
            boolean canDownload, String directoryLocator, String providerRevision, String contentHash,
            String contentHashAlgorithm, String shortcutTargetId, String shortcutTargetMimeType) {

        @Override
        public String toString() {
            return "Entry[kind=" + kind + "]";
        }
    }

    public record Page(List<Entry> items, String continuation) {
    }

    static final int MAX_BODY = 4 * 1024 * 1024;
    public static final int MAX_PAGE_SIZE = 1000;
    static final String FOLDER_MIME = "application/vnd.google-apps.folder";
    static final String SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
    private static final String NATIVE_PREFIX = "application/vnd.google-apps.";
    static final String GOOGLE_FILE_FIELDS = "id,name,mimeType,size,modifiedTime,trashed,capabilities/canDownload,"
            + "headRevisionId,md5Checksum,shortcutDetails/targetId,shortcutDetails/targetMimeType";
    static final String GOOGLE_LIST_FIELDS = "nextPageToken,files(" + GOOGLE_FILE_FIELDS + ")";
    public static final Pattern GOOGLE_ID = Pattern.compile("^[A-Za-z0-9_-]{1,256}$");
    public static final Pattern DROPBOX_ID = Pattern.compile("^id:[A-Za-z0-9_-]{1,256}$");
    public static final Pattern DROPBOX_DIRECTORY = Pattern.compile("^/[^\\p{Cntrl}]{1,4095}$");
    public static final Pattern CONTINUATION = Pattern.compile("^[\\x21-\\x7e]{1,8192}$");
    private static final Set<String> RATE_LIMIT_REASONS =
            Set.of("rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED", "dailyLimitExceeded",
                    "quotaExceeded");
    private static final Set<String> SCOPE_REASONS = Set.of("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT");
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final int MAX_ATTEMPTS = 3;
    private static final Duration MAX_RETRY_WAIT = Duration.ofSeconds(2);

    private final HttpClient http;
    private final ProviderEndpoints endpoints;
    private final Duration requestTimeout;
    private final ProviderReader.Sleeper sleeper;

    public ProviderMetadata(ProviderEndpoints endpoints, Duration connectTimeout, Duration requestTimeout,
            ProviderReader.Sleeper sleeper) {
        this.http = HttpClient.newBuilder().connectTimeout(connectTimeout).followRedirects(HttpClient.Redirect.NEVER)
                .version(HttpClient.Version.HTTP_1_1).build();
        this.endpoints = endpoints;
        this.requestTimeout = requestTimeout;
        this.sleeper = sleeper;
    }

    /**
     * Direct children of {@code directory} (null = the account root), one provider page. A non-null
     * {@code continuation} is the previous page's value for the same directory.
     */
    public Page list(Credential credential, String directory, String continuation, int pageSize) throws ReadException {
        if (pageSize < 1 || pageSize > MAX_PAGE_SIZE || (continuation != null && !CONTINUATION.matcher(continuation).matches())) {
            throw ReadException.invalid();
        }
        return credential.provider == Provider.GOOGLE_DRIVE ? googleList(credential, directory, continuation, pageSize)
                : dropboxList(credential, directory, continuation, pageSize);
    }

    /** One file's or folder's current metadata by its stable provider id. */
    public Entry get(Credential credential, String fileId) throws ReadException {
        if (credential.provider == Provider.GOOGLE_DRIVE) {
            if (fileId == null || !GOOGLE_ID.matcher(fileId).matches()) {
                throw ReadException.invalid();
            }
            URI uri = URI.create(endpoints.googleDriveApi() + "/files/" + fileId + "?fields=" + enc(GOOGLE_FILE_FIELDS)
                    + "&supportsAllDrives=true");
            JsonNode node = send(credential, HttpRequest.newBuilder(uri).GET());
            if (node.path("trashed").asBoolean(false)) {
                throw new ReadException("not_found", 404);
            }
            Entry entry = google(node);
            if (entry == null || !entry.id().equals(fileId)) {
                throw invalidResponse();
            }
            return entry;
        }
        if (fileId == null || !DROPBOX_ID.matcher(fileId).matches()) {
            throw ReadException.invalid();
        }
        Map<String, Object> args = new LinkedHashMap<>();
        args.put("path", fileId);
        args.put("include_deleted", false);
        JsonNode node = dropboxPost(credential, "/files/get_metadata", args);
        if ("deleted".equals(text(node, ".tag"))) {
            throw new ReadException("not_found", 404);
        }
        Entry entry = dropbox(node);
        if (entry == null || !entry.id().equals(fileId)) {
            throw invalidResponse();
        }
        return entry;
    }

    // --- Google Drive ---------------------------------------------------------------------------

    private Page googleList(Credential credential, String directory, String pageToken, int pageSize) throws ReadException {
        String folder = directory == null ? "root" : directory;
        if (!GOOGLE_ID.matcher(folder).matches()) {
            throw ReadException.invalid();
        }
        // The id is restricted to Drive's id alphabet, so it can't break out of the quoted value.
        String q = "'" + folder + "' in parents and trashed = false";
        StringBuilder url = new StringBuilder(endpoints.googleDriveApi().toString()).append("/files?q=").append(enc(q))
                .append("&pageSize=").append(pageSize).append("&fields=").append(enc(GOOGLE_LIST_FIELDS))
                .append("&orderBy=").append(enc("folder,name")).append("&spaces=drive&corpora=user")
                .append("&supportsAllDrives=true&includeItemsFromAllDrives=false");
        if (pageToken != null) {
            url.append("&pageToken=").append(enc(pageToken));
        }
        JsonNode body = send(credential, HttpRequest.newBuilder(URI.create(url.toString())).GET());
        JsonNode files = body.get("files");
        if (files != null && !files.isArray()) {
            throw invalidResponse();
        }
        List<Entry> items = new ArrayList<>();
        if (files != null) {
            for (JsonNode node : files) {
                if (node.path("trashed").asBoolean(false)) {
                    continue; // the query excludes trash already; second line of defense
                }
                Entry entry = google(node);
                if (entry != null) {
                    items.add(entry);
                }
            }
        }
        String next = text(body, "nextPageToken");
        if (next != null && !CONTINUATION.matcher(next).matches()) {
            throw invalidResponse();
        }
        return new Page(items, next == null || next.isEmpty() ? null : next);
    }

    /** Maps one Drive file resource; null without a usable id. Never invents sizes. */
    static Entry google(JsonNode node) {
        String id = text(node, "id");
        if (id == null || !GOOGLE_ID.matcher(id).matches()) {
            return null;
        }
        String mime = text(node, "mimeType");
        String kind;
        if (FOLDER_MIME.equals(mime)) {
            kind = "FOLDER";
        } else if (SHORTCUT_MIME.equals(mime)) {
            kind = "SHORTCUT";
        } else if (mime != null && mime.startsWith(NATIVE_PREFIX)) {
            kind = "PROVIDER_DOCUMENT";
        } else {
            kind = "FILE";
        }
        boolean file = "FILE".equals(kind);
        Long size = file ? parseSize(text(node, "size")) : null;
        boolean canDownload = file && node.path("capabilities").path("canDownload").asBoolean(false);
        JsonNode shortcut = node.path("shortcutDetails");
        String targetId = "SHORTCUT".equals(kind) ? text(shortcut, "targetId") : null;
        String md5 = file ? text(node, "md5Checksum") : null;
        String name = text(node, "name");
        return new Entry(id, name == null ? "" : name, kind, mime, size, parseInstant(text(node, "modifiedTime")),
                canDownload, "FOLDER".equals(kind) ? id : null, file ? text(node, "headRevisionId") : null, md5,
                md5 == null ? null : "md5", targetId != null && GOOGLE_ID.matcher(targetId).matches() ? targetId : null,
                "SHORTCUT".equals(kind) ? text(shortcut, "targetMimeType") : null);
    }

    // --- Dropbox --------------------------------------------------------------------------------

    private Page dropboxList(Credential credential, String directory, String cursor, int pageSize) throws ReadException {
        JsonNode body;
        if (cursor == null) {
            if (directory != null && !DROPBOX_DIRECTORY.matcher(directory).matches()) {
                throw ReadException.invalid();
            }
            Map<String, Object> args = new LinkedHashMap<>();
            args.put("path", directory == null ? "" : directory);
            args.put("recursive", false);
            args.put("include_deleted", false);
            args.put("include_mounted_folders", true);
            args.put("include_non_downloadable_files", true);
            args.put("limit", pageSize); // Dropbox documents the limit as approximate
            body = dropboxPost(credential, "/files/list_folder", args);
        } else {
            body = dropboxPost(credential, "/files/list_folder/continue", Map.of("cursor", cursor));
        }
        JsonNode entries = body.get("entries");
        if (entries == null || !entries.isArray()) {
            throw invalidResponse();
        }
        List<Entry> items = new ArrayList<>();
        for (JsonNode node : entries) {
            if ("deleted".equals(text(node, ".tag"))) {
                continue;
            }
            Entry entry = dropbox(node);
            if (entry != null) {
                items.add(entry);
            }
        }
        String next = text(body, "cursor");
        boolean more = body.path("has_more").asBoolean(false);
        if (more && (next == null || !CONTINUATION.matcher(next).matches())) {
            throw invalidResponse();
        }
        return new Page(items, more ? next : null);
    }

    /** Maps a Dropbox files.Metadata; null for unknown types or unusable ids. Links are never followed. */
    static Entry dropbox(JsonNode node) {
        String tag = text(node, ".tag");
        String id = text(node, "id");
        if (id == null || !DROPBOX_ID.matcher(id).matches()) {
            return null;
        }
        String name = text(node, "name");
        name = name == null ? "" : name;
        if ("folder".equals(tag)) {
            String path = text(node, "path_lower");
            return new Entry(id, name, "FOLDER", null, null, null, false,
                    path != null && DROPBOX_DIRECTORY.matcher(path).matches() ? path : null, null, null, null, null, null);
        }
        if (!"file".equals(tag)) {
            return null;
        }
        Instant modified = parseInstant(text(node, "server_modified"));
        String rev = text(node, "rev");
        JsonNode symlink = node.get("symlink_info");
        if (symlink != null && symlink.isObject()) {
            return new Entry(id, name, "SHORTCUT", null, null, modified, false, null, rev, null, null, null, null);
        }
        if (!node.path("is_downloadable").asBoolean(true)) {
            return new Entry(id, name, "PROVIDER_DOCUMENT", null, null, modified, false, null, rev, null, null, null, null);
        }
        JsonNode size = node.get("size");
        Long bytes = size != null && size.isIntegralNumber() && size.canConvertToLong() && size.asLong() >= 0
                ? size.asLong() : null;
        String hash = text(node, "content_hash");
        return new Entry(id, name, "FILE", null, bytes, modified, true, null, rev, hash,
                hash == null ? null : "dropbox-content-hash", null, null);
    }

    private JsonNode dropboxPost(Credential credential, String path, Map<String, Object> args) throws ReadException {
        if (credential.rootNamespaceId == null) {
            throw ReadException.invalid();
        }
        Map<String, String> root = new LinkedHashMap<>();
        root.put(".tag", "root");
        root.put("root", credential.rootNamespaceId);
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(endpoints.dropboxApi() + path))
                .header("Content-Type", "application/json")
                .header("Dropbox-API-Path-Root", JSON.writeValueAsString(root))
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(args)));
        return send(credential, request);
    }

    // --- transport ------------------------------------------------------------------------------

    private JsonNode send(Credential credential, HttpRequest.Builder builder) throws ReadException {
        HttpRequest request = builder.timeout(requestTimeout).header("Authorization", "Bearer " + credential.accessToken)
                .header("Accept", "application/json").build();
        ReadException last = null;
        for (int attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            Duration wait;
            try {
                HttpResponse<InputStream> response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
                byte[] body;
                try (InputStream in = response.body()) {
                    body = in.readNBytes(MAX_BODY + 1);
                }
                int status = response.statusCode();
                if (status == 200) {
                    if (body.length > MAX_BODY) {
                        throw new ReadException("response_too_large", 502);
                    }
                    JsonNode node = parse(body);
                    if (node == null) {
                        throw invalidResponse();
                    }
                    return node;
                }
                Duration retryAfter = retryAfter(response.headers().firstValue("Retry-After").orElse(null));
                ReadException failure = classify(credential.provider, status, parse(body), retryAfter);
                boolean retryable = "unavailable".equals(failure.code()) || "rate_limited".equals(failure.code());
                if (!retryable) {
                    throw failure;
                }
                last = failure;
                wait = retryAfter != null ? retryAfter : Duration.ofMillis(200L << attempt);
            } catch (IOException e) {
                last = new ReadException("unavailable", 502);
                wait = Duration.ofMillis(200L << attempt);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ReadException("cancelled", 409);
            }
            if (attempt + 1 >= MAX_ATTEMPTS || wait.compareTo(MAX_RETRY_WAIT) > 0) {
                break;
            }
            try {
                sleeper.sleep(wait);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ReadException("cancelled", 409);
            }
        }
        throw last;
    }

    /** Provider status → stable local code (the same codes the content reader uses where they overlap). */
    static ReadException classify(Provider provider, int status, JsonNode body, Duration retryAfter) {
        JsonNode error = body == null ? null : body.get("error");
        if (status == 401) {
            String tag = provider == Provider.DROPBOX ? text(error, ".tag") : null;
            return "missing_scope".equals(tag) ? new ReadException("permission_missing", 409)
                    : new ReadException("credential_rejected", 409);
        }
        if (status == 429) {
            Duration wait = retryAfter;
            if (wait == null && error != null && error.path("retry_after").isIntegralNumber()) {
                wait = Duration.ofSeconds(Math.max(0, error.path("retry_after").asLong()));
            }
            return new ReadException("rate_limited", 429, wait);
        }
        if (status == 403 && provider == Provider.GOOGLE_DRIVE) {
            Set<String> reasons = googleReasons(error);
            if (reasons.stream().anyMatch(RATE_LIMIT_REASONS::contains)) {
                return new ReadException("rate_limited", 429, retryAfter);
            }
            if (reasons.stream().anyMatch(SCOPE_REASONS::contains)) {
                return new ReadException("permission_missing", 409);
            }
            return new ReadException("forbidden", 403);
        }
        if (status == 403) {
            return new ReadException("forbidden", 403);
        }
        if (status == 404) {
            return new ReadException("not_found", 404);
        }
        if (status == 409 && provider == Provider.DROPBOX) {
            String tag = text(error, ".tag");
            if ("reset".equals(tag)) {
                return new ReadException("continuation_expired", 409);
            }
            if ("path".equals(tag)) {
                return "not_found".equals(text(error.path("path"), ".tag")) ? new ReadException("not_found", 404)
                        : new ReadException("forbidden", 403);
            }
            return new ReadException("provider_error", 502);
        }
        if (status == 422 && provider == Provider.DROPBOX) {
            return new ReadException("needs_reconnect", 409); // the account's root namespace is gone
        }
        if (status == 400) {
            return new ReadException("provider_error", 502);
        }
        if (status >= 500) {
            return new ReadException("unavailable", 502, retryAfter);
        }
        return new ReadException("provider_error", 502);
    }

    private static Set<String> googleReasons(JsonNode error) {
        Set<String> reasons = new HashSet<>();
        if (error == null) {
            return reasons;
        }
        for (JsonNode e : error.path("errors")) {
            String reason = text(e, "reason");
            if (reason != null) {
                reasons.add(reason);
            }
        }
        for (JsonNode d : error.path("details")) {
            String reason = text(d, "reason");
            if (reason != null) {
                reasons.add(reason);
            }
        }
        return reasons;
    }

    private static Duration retryAfter(String value) {
        if (value == null) {
            return null;
        }
        try {
            long seconds = Long.parseLong(value.trim());
            return seconds < 0 ? null : Duration.ofSeconds(seconds);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static JsonNode parse(byte[] body) {
        try {
            JsonNode node = JSON.readTree(body);
            return node != null && node.isObject() ? node : null;
        } catch (JacksonException | IllegalArgumentException e) {
            return null;
        }
    }

    private static ReadException invalidResponse() {
        return new ReadException("invalid_provider_response", 502);
    }

    static String text(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        return value != null && value.isString() ? value.asString() : null;
    }

    private static String enc(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private static Long parseSize(String value) {
        if (value == null) {
            return null;
        }
        try {
            long size = Long.parseLong(value);
            return size >= 0 ? size : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Instant parseInstant(String value) {
        if (value == null) {
            return null;
        }
        try {
            return Instant.parse(value);
        } catch (DateTimeParseException e) {
            return null;
        }
    }
}
