package com.hyperdrive.agent.vfs;

import com.hyperdrive.agent.read.CancelToken;
import com.hyperdrive.agent.read.CredentialRegistry;
import com.hyperdrive.agent.read.ProviderMetadata;
import com.hyperdrive.agent.read.ReadException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Batch 14: chooses where a mount's metadata comes from.
 *
 * <ul>
 *   <li><b>Direct</b> mounts (model C): the accounts the desktop sent with the mount, and folder
 *       listings / file metadata straight from Google Drive or Dropbox ({@link ProviderMetadata}),
 *       with the same per-account credential the mounted reads use. A missing credential is
 *       requested through the {@link CredentialBroker} (the desktop's pump answers); a credential the
 *       provider rejects is renewed once.</li>
 *   <li>Backend-grant mounts (self-hosted, unsupported; fixture checks): unchanged, the backend's
 *       grant-scoped VFS API.</li>
 * </ul>
 */
public final class MountMetadataSource implements MetadataSource {

    static final Duration CREDENTIAL_WAIT = Duration.ofSeconds(20);

    private final MetadataSource backend;
    private final ProviderMetadata providers;
    private final CredentialBroker broker;
    private final CredentialRegistry credentials;

    public MountMetadataSource(MetadataSource backend, ProviderMetadata providers, CredentialBroker broker,
            CredentialRegistry credentials) {
        this.backend = backend;
        this.providers = providers;
        this.broker = broker;
        this.credentials = credentials;
    }

    @Override
    public List<Account> accounts(MountRegistry.Mount mount) throws MetadataException {
        return mount.direct() ? mount.accounts() : backend.accounts(mount);
    }

    @Override
    public Page files(MountRegistry.Mount mount, UUID accountId, String directory, String continuation, int pageSize)
            throws MetadataException {
        if (!mount.direct()) {
            return backend.files(mount, accountId, directory, continuation, pageSize);
        }
        ProviderMetadata.Page page = withCredential(mount, accountId,
                credential -> providers.list(credential, directory, continuation, pageSize));
        List<Entry> items = new ArrayList<>(page.items().size());
        for (ProviderMetadata.Entry e : page.items()) {
            items.add(new Entry(e.id(), e.name(), e.kind(), e.sizeBytes(), e.modifiedAt(), e.directoryLocator(),
                    e.providerRevision(), e.canDownload()));
        }
        return new Page(items, page.continuation());
    }

    @Override
    public FileMeta file(MountRegistry.Mount mount, UUID accountId, String fileId) throws MetadataException {
        if (!mount.direct()) {
            return backend.file(mount, accountId, fileId);
        }
        Account account = account(mount, accountId);
        ProviderMetadata.Entry e = withCredential(mount, accountId, credential -> providers.get(credential, fileId));
        return new FileMeta(e.id(), account.provider(), e.kind(), e.sizeBytes(), e.providerRevision(), e.canDownload(),
                e.modifiedAt());
    }

    private interface ProviderCall<T> {
        T call(CredentialRegistry.Credential credential) throws ReadException;
    }

    private <T> T withCredential(MountRegistry.Mount mount, UUID accountId, ProviderCall<T> call)
            throws MetadataException {
        Account account = account(mount, accountId);
        CredentialRegistry.Provider provider = CredentialRegistry.Provider.valueOf(account.provider());
        try {
            for (int attempt = 0; ; attempt++) {
                String handle = broker.credentialFor(mount.generation(), accountId, provider, CREDENTIAL_WAIT,
                        new CancelToken());
                try {
                    return call.call(credentials.get(handle));
                } catch (ReadException e) {
                    // One renewal when the provider rejects the token (expired early or revoked).
                    if (!"credential_rejected".equals(e.code()) || attempt > 0 || !broker.rejected(accountId, handle)) {
                        throw e;
                    }
                }
            }
        } catch (ReadException e) {
            throw new MetadataException(e.code(), e.httpStatus());
        }
    }

    private static Account account(MountRegistry.Mount mount, UUID accountId) throws MetadataException {
        for (Account a : mount.accounts()) {
            if (a.id().equals(accountId)) {
                return a;
            }
        }
        throw new MetadataException("account_not_found", 404);
    }
}
