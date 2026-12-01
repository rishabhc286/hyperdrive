package com.hyperdrive.agent.read;

import java.net.URI;

/**
 * Fixed provider endpoints. Production uses {@link #PRODUCTION} only; there is no bootstrap field,
 * API field, environment variable or system property that changes them. Tests construct the agent
 * in-process with local mock servers instead.
 *
 * <p>{@code dropboxApi} (Batch 14) is Dropbox's RPC host for metadata ({@code files/list_folder},
 * {@code files/get_metadata}); file bytes come from {@code dropboxContentApi}.
 */
public record ProviderEndpoints(URI googleDriveApi, URI dropboxContentApi, URI dropboxApi) {

    public static final ProviderEndpoints PRODUCTION = new ProviderEndpoints(
            URI.create("https://www.googleapis.com/drive/v3"),
            URI.create("https://content.dropboxapi.com/2"),
            URI.create("https://api.dropboxapi.com/2"));

    /** Tests: one local mock server serves both Dropbox hosts. */
    public ProviderEndpoints(URI googleDriveApi, URI dropboxContentApi) {
        this(googleDriveApi, dropboxContentApi, dropboxContentApi);
    }
}
