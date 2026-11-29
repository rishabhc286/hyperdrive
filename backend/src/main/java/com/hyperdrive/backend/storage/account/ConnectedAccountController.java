package com.hyperdrive.backend.storage.account;

import com.hyperdrive.backend.auth.session.SessionPrincipal;
import com.hyperdrive.backend.config.ConditionalOnAuthEnabled;
import com.hyperdrive.backend.storage.files.StorageFilesService;
import com.hyperdrive.backend.storage.files.FileListing;
import com.hyperdrive.backend.storage.provider.ProviderFile;
import com.hyperdrive.backend.web.ApiException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Connected storage accounts and read-only browsing. Ownership is checked against the session's
 * user before any provider call; another user's account id behaves exactly like an unknown one.
 */
@RestController
@RequestMapping("/api/v1/accounts")
@ConditionalOnAuthEnabled
public class ConnectedAccountController {

    public record AccountList(List<ConnectedAccount> items) {
    }

    private final ConnectedAccountService accounts;
    private final StorageFilesService files;
    private final ProviderRevocationService revocation;
    private final com.hyperdrive.backend.audit.AuditLog audit;

    public ConnectedAccountController(ConnectedAccountService accounts, StorageFilesService files,
            ProviderRevocationService revocation, com.hyperdrive.backend.audit.AuditLog audit) {
        this.audit = audit;
        this.accounts = accounts;
        this.files = files;
        this.revocation = revocation;
    }

    @GetMapping
    public ResponseEntity<AccountList> list(@AuthenticationPrincipal SessionPrincipal principal) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new AccountList(accounts.list(principal.userId())));
    }

    @GetMapping("/{accountId}")
    public ResponseEntity<ConnectedAccount> get(@AuthenticationPrincipal SessionPrincipal principal,
            @PathVariable UUID accountId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(accounts.find(principal.userId(), accountId).orElseThrow(ConnectedAccountController::notFound));
    }

    /**
     * Unlinks the storage account from HyperDrive and deletes the stored credentials. Remote files,
     * the HyperDrive user and the provider-side grant are untouched (see docs/google-drive.md).
     */
    @DeleteMapping("/{accountId}")
    public ResponseEntity<Void> disconnect(@AuthenticationPrincipal SessionPrincipal principal,
            @PathVariable UUID accountId) {
        String provider = accounts.findOwned(principal.userId(), accountId).map(a -> a.provider().name()).orElse(null);
        if (!accounts.disconnect(principal.userId(), accountId)) {
            throw notFound();
        }
        audit.record(com.hyperdrive.backend.audit.AuditLog.Event.ACCOUNT_DISCONNECTED, principal.userId(),
                principal.sessionId(), accountId, provider, "removed");
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    /**
     * "Revoke provider access and disconnect": a separate, explicitly confirmed action. Dropbox
     * only; Google Drive answers 409 {@code revocation_unsupported} and nothing changes. Always
     * disconnects locally after the attempt and reports {@code confirmed}, {@code failed} or
     * {@code unknown}.
     */
    @PostMapping("/{accountId}/revoke-and-disconnect")
    public ResponseEntity<RevocationResponse> revokeAndDisconnect(@AuthenticationPrincipal SessionPrincipal principal,
            @PathVariable UUID accountId) {
        ProviderRevocationService.Result result;
        try {
            result = revocation.revokeAndDisconnect(principal.userId(), accountId).orElseThrow(ConnectedAccountController::notFound);
        } catch (ProviderRevocationService.UnsupportedProviderException e) {
            throw new ApiException(HttpStatus.CONFLICT, "revocation_unsupported",
                    "Automatic revocation isn't offered for this provider; disconnect and remove access in the provider's account settings.");
        }
        audit.record(com.hyperdrive.backend.audit.AuditLog.Event.ACCOUNT_REVOKE_AND_DISCONNECT, principal.userId(),
                principal.sessionId(), accountId, "DROPBOX",
                "revocation_" + result.outcome().name().toLowerCase(java.util.Locale.ROOT));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(new RevocationResponse(result.outcome().name().toLowerCase(java.util.Locale.ROOT), result.reason(),
                        result.disconnected()));
    }

    public record RevocationResponse(String revocation, String reason, boolean disconnected) {
    }

    /**
     * Direct children of {@code directory} (a folder's {@code directoryLocator}; the account root when
     * omitted). {@code continuation} is the opaque value from the previous page of the same listing.
     */
    @GetMapping("/{accountId}/files")
    public ResponseEntity<FileListing> listFiles(@AuthenticationPrincipal SessionPrincipal principal,
            @PathVariable UUID accountId, @RequestParam(required = false) String directory,
            @RequestParam(required = false) String continuation, @RequestParam(required = false) Integer pageSize) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(files.list(principal.userId(), accountId, directory, continuation, pageSize));
    }

    /** Metadata by stable provider id (Dropbox ids look like {@code id:...}; URL-encode the segment). */
    @GetMapping("/{accountId}/files/{fileId}")
    public ResponseEntity<ProviderFile> getFile(@AuthenticationPrincipal SessionPrincipal principal,
            @PathVariable UUID accountId, @PathVariable String fileId) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(files.get(principal.userId(), accountId, fileId));
    }

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "account_not_found", "Connected account not found.");
    }
}
