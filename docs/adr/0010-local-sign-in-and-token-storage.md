# ADR 0010: Connecting Google Drive and Dropbox from the app (model C)

- **Status:** accepted (Batch 13, approved 2026-12-01); **implemented in Batch 14** (PR #14, merged
  2026-12-01), unit-tested with fakes. **First live run 2026-12-01 (owner-reported):** Google needed the
  Desktop client secret (now built in, owner decision A); after that and a direct-mount fix, Google
  Drive and Dropbox connected and files opened from the drive. Remaining checklist items:
  [sign-in.md](../sign-in.md#live-results).
- **Depends on:** [ADR 0009](0009-release-model-c-local-only.md)
- **Will supersede for the released app:** [ADR 0002](0002-provider-access-token-delegation.md)
  (backend delegation) and the backend part of
  [ADR 0004](0004-vfs-transport-and-scoped-metadata-authorization.md) (metadata grants).

## Sources (official documentation, read 2026-12-01)

Google:
- G1 <https://developers.google.com/identity/protocols/oauth2/native-app> (installed apps)
- G2 <https://developers.google.com/identity/protocols/oauth2> (refresh-token expiration, revocation)
- G3 <https://developers.google.com/workspace/drive/api/guides/api-specific-auth> (Drive scope classes)
- G4 <https://support.google.com/cloud/answer/13464321> (verification requirements)
- G5 <https://support.google.com/cloud/answer/13465431> and
  <https://support.google.com/cloud/answer/13463816> (security assessment, yearly)
- G6 <https://support.google.com/cloud/answer/13464323> (exemptions)

Dropbox:
- D1 <https://docs.dropboxapi.com/dropbox-api/docs/oauth> (OAuth guide; old URL developers.dropbox.com/oauth-guide redirects here)
- D2 <https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization> (authorize/token endpoints)
- D3 <https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/auth/token-revoke>
- D4 <https://docs.dropboxapi.com/dropbox-api/docs/developer-resources/developer-guide> (development limits, production approval)

The pages were read through a fetch tool. Wording is quoted from them, and anything they don't
state is marked **UNVERIFIED**.

## What the providers allow (findings)

| Question | Google ("Desktop app" client) | Dropbox |
| --- | --- | --- |
| Client secret needed? | A secret is issued but desktop apps "are public clients and cannot keep secrets confidential". `client_secret` is **optional** in the token exchange (G1). "The client secret is obviously not treated as a secret" (G2). | **No secret with PKCE.** The token and refresh examples send `code_verifier` / `refresh_token` with `client_id` only (D2). Requires the "Allow public clients" setting in the App Console (D1). |
| PKCE | "Always use PKCE"; `S256` recommended (G1) | `S256` or `plain`; "Using `S256` is the recommended approach" (D1) |
| Loopback redirect | Recommended for Windows desktop apps: "start an HTTP listener on a random available port" on the loopback IP. `localhost` works too but "may cause issues with client firewalls" (G1). Whether *any* port is accepted without registration: **UNVERIFIED** (implied by "random", not stated). | Redirect must be "the exact URI registered … even 'localhost' must be listed". Non-HTTPS is allowed only for localhost (D2). Whether `127.0.0.1` counts and whether ports are wildcarded: **UNVERIFIED**. Treat the port as part of the exact URI. |
| Custom link (`hyperdrive://`) | **Not allowed**: "Custom URI schemes are no longer supported due to the risk of app impersonation" (G1) | Not mentioned in the pages read: **UNVERIFIED** |
| Copy/paste code (no redirect) | Manual copy/paste "is no longer supported" (G1) | Supported: without `redirect_uri` "the `code` will be presented directly to the user" (D2) |
| `state` | Required for CSRF protection (G1) | "Should be used to protect against cross-site request forgery", ≤ 2000 bytes (D2) |
| Access token lifetime | Short-lived (`expires_in`) | Short-lived. Examples show `expires_in: 14400` (4 h), which is an example, not a promise (D1, D2) |
| Refresh token | Expires after **7 days** while the project is External + **Testing** (unless only basic profile scopes). Also lost after 6 months unused or past **100 refresh tokens per Google account per client** (G2). | "Long-lived and won't expire automatically" unless `refresh_token_expiration_seconds` is set (D2) |
| Revocation | `POST https://oauth2.googleapis.com/revoke`. An access token also revokes its refresh token, and it "might take some time" to take full effect (G2). G1 also says revoking invalidates tokens "for all clients registered under that project". Exact scope **UNVERIFIED**. | `POST /2/auth/token/revoke` disables the token, its refresh token and that refresh token's other access tokens (D3) |
| User limits before approval | Unverified/Testing apps: 100-user cap (G6) | Development: up to 500 users. At 50 linked users there are 2 weeks to get production approval, or linking is frozen (D4) |
| Scope class | `drive.readonly` is **restricted** (G3) | Scopes are reviewed for least privilege at production review (D4) |

**Conclusion: use a loopback redirect for both providers, not a `hyperdrive://` link.** Google
forbids custom schemes for desktop clients. For Dropbox they are unverified, and loopback works
the same way for both. The roadmap item "loopback/custom-link sign-in" therefore becomes
"loopback sign-in". The Dropbox copy/paste mode is kept only as a fallback idea, not planned.

## Decision (proposed)

### 1. Connect flow (same for both providers)

1. The user clicks **Connect Google Drive** or **Connect Dropbox** in the app.
2. The desktop **main process** (never the renderer) creates:
   - a fresh **code verifier**: 32 random bytes, base64url (43 characters, inside both
     providers' 43–128 character rule);
   - its `S256` challenge;
   - a fresh **`state`**: 32 random bytes, base64url, valid for one attempt only.
3. It starts a one-shot HTTP listener on **127.0.0.1**:
   - **Google:** a random free port, as G1 recommends.
   - **Dropbox:** a small fixed list of ports. Each one is registered exactly in the App Console
     as `http://localhost:<port>/callback` or `http://127.0.0.1:<port>/callback`, whichever the
     console accepts. Proposed list: 3 ports; the numbers are chosen in the build batch.
   - In both cases the listener binds 127.0.0.1 only. It accepts exactly one request on
     `/callback`, then closes, and times out after 10 minutes.
4. It opens the **system browser** (`shell.openExternal`) on the provider's authorize URL with:
   - `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`,
     `code_challenge_method=S256` and `state`;
   - Google: `access_type=offline`, the scope `drive.readonly` (plus `openid email` for account
     identity), and `prompt=consent` only on reconnect;
   - Dropbox: `token_access_type=offline` and the scopes
     `account_info.read files.metadata.read files.content.read`.

   Embedded web views are not used.
5. On the callback the main process checks that `state` matches **exactly** (constant-time). It
   rejects a missing, wrong or repeated state, and any `error=` response. It then exchanges the
   code with the verifier:
   - **Google:** sends the client id **and the Desktop client's bundled, non-confidential secret**.
     Tested live on 2026-12-01: without it, Google's token endpoint answers "client_secret is
     missing". Owner decision the same day (option A): ship it. PKCE is kept.
   - **Dropbox:** sends the client id only.
6. The browser tab gets a static "You can close this tab" page. It shows no codes, tokens or
   emails.
7. Identity:
   - **Google:** the ID token's `sub` (validated issuer, audience and expiry; `nonce` sent and
     checked).
   - **Dropbox:** `account_id` from `users/get_current_account`.

   The stable account key is provider + that id, never the email. Reconnecting the same account
   updates it in place.
8. Verifier, state and code are held in memory only and dropped after the exchange or timeout.
   They are never written to disk or logs.

**Untested on this machine (must be verified live in the build batch):**
- whether Google accepts a random port for a Desktop client without registration;
- whether Dropbox accepts `127.0.0.1` and which exact port forms it accepts;
- whether `token_access_type=offline` together with PKCE returns a refresh token (D1 documents
  both separately).

### 2. Token storage (DPAPI)

- **Location:** `%APPDATA%\HyperDrive\accounts\<sha256(provider:accountId), 32 hex>.json`.
- **What is stored:**
  - in plaintext: the provider, the account id, display name and email (shown in the UI),
    granted scopes, `connectedAt` and `status`;
  - **encrypted:** the refresh token, wrapped with Electron `safeStorage.encryptString`
    (Windows DPAPI, current-user scope), the same mechanism as the cache key today.
- **Access tokens** are kept in memory only and never written to disk.
- **If `safeStorage` is unavailable:** connecting is refused with a clear message. There is no
  plaintext fallback.
- **Writes:** temp file + atomic rename. A file that won't decrypt is treated as "needs reconnect"
  and deleted after the user confirms.
- **Who can read it:** any process running as the same Windows user can ask DPAPI to unwrap it.
  This is the same trust boundary as today's session and cache key (documented in
  [threat-model.md](../threat-model.md)); it is not a defense against malware running as the user.

### 3. Refresh and the agent

- The main process refreshes an access token when the agent asks for one (the existing
  `credential-requests` pump, `VfsCredentialPump`) or when it has less than 5 minutes left.
  Requests are single-flight per account.
- The access token goes to the agent over the existing authenticated loopback admin channel, as
  ADR 0002 does today, but sourced from the provider instead of the backend. The agent's
  `CredentialRegistry` / `CredentialBroker` rules (renew-ahead, back-off, sticky failure) stay.
- The VFS still never sees tokens.
- **Refresh failure handling:**
  - `invalid_grant` (Google), or `invalid_grant` / 400 (Dropbox): the account is marked **Needs
    reconnect**, its reads fail cleanly, and the refresh token is deleted.
  - Network errors: back off without touching the stored token.
- **Google while in Testing:** every refresh token dies after 7 days (G2). The app should say so
  ("Google Drive (testing): reconnect weekly") and not treat it as an error.

### 4. Logout, disconnect and revoke

There is no HyperDrive sign-in, so "logout" becomes **Remove all accounts from this PC**.

| Action | What happens on this PC | At the provider |
| --- | --- | --- |
| **Disconnect** (per account; unchanged rule) | Cancel reads, invalidate handles, purge that account's cache, delete its token file | Nothing. Local unlinking only, no silent revocation |
| **Revoke access and disconnect** (Dropbox, explicit) | As Disconnect | `POST /2/auth/token/revoke` (D3) before the local delete; if it fails, the user is told and can retry or disconnect locally |
| **Revoke** (Google) | As Disconnect | **Manual-only stays** (owner, 2026-12-01): link to myaccount.google.com/permissions until the project-wide wording in G1 is clarified. The old blocker (sign-in and Drive sharing one Cloud project) goes away in model C. |
| **Remove all accounts from this PC** | Disconnect every account, end the cache session, delete the cache key and all token files | Nothing (each Dropbox account still offers explicit revoke first) |
| **Uninstall** | Asks whether to remove local data. If yes: as "Remove all accounts" plus settings and logs | Nothing. Uninstall text says how to revoke at Google/Dropbox |

### 5. What is bundled in the app

| Item | Secret? | Notes |
| --- | --- | --- |
| Google OAuth **client id** (Desktop app type) | No | Public by design |
| Google **client secret** of that Desktop client | **Not confidential** per G1/G2 | **Bundled** (build-time `MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET`): Google's token endpoint requires it (live, 2026-12-01; owner decision A). Sent only in the body of Google token requests (code exchange, refresh); never in a URL, log, error or the renderer. Anyone with the app can extract it; what it allows alone is presenting a consent screen as this client, and the user must still approve |
| Dropbox **app key** | No | No app secret is bundled (PKCE, public client) |
| API endpoints, scopes | No | Fixed in code |

Nothing else secret ships. The `.env` / dev-env secrets of the self-hosted backend are not used.

#### Where the Google client secret comes from (owner decision 2026-12-06, Batch 18)

**The secret is embedded in release builds.** Only the release workflow (`release.yml` on a `v*` tag, which
calls `installer.yml` with `release: true`) puts it in an installer. It comes from the GitHub repository
**secret** `HYPERDRIVE_GOOGLE_CLIENT_SECRET` (not a variable). It never goes in the repository, a committed
or shared file, PR/CI builds or local installer builds. The client ids come from the repository variables
`HYPERDRIVE_GOOGLE_CLIENT_ID` and `HYPERDRIVE_DROPBOX_APP_KEY`.

Why:
- **Google requires it.** For this Desktop-app client, Google's token endpoint refused the code exchange
  without the secret ("client_secret is missing", live 2026-12-01). Without it, released apps can't connect
  Google Drive at all.
- **Google says it isn't confidential for installed apps.** Desktop apps "are public clients and cannot keep
  secrets confidential" (G1), and the installed-app secret "is obviously not treated as a secret" (G2).
  Anyone who has the installer can extract it; that can't be prevented. Its protection comes from elsewhere:
  - loopback redirect: a copycat needs code on the user's PC;
  - PKCE on the code exchange;
  - the user's own consent screen;
  - tokens stay on the PC (DPAPI).
- **Keeping it out of the repository still matters.** Its value can't leak through the source, forks or
  secret scanners (GitGuardian/the repo scan would flag it). A rotation is then a change to one repository
  secret plus a new release, with no commit. And only one reviewed path produces builds that carry it.

How it's enforced: `desktop/scripts/installer/no-google-secret.mjs` runs in `prepare.mjs` and as
electron-builder's `beforePack` hook. It **fails any build that contains a Google client secret** unless it is
the release workflow in GitHub Actions on a `v*` tag (`HYPERDRIVE_RELEASE_BUILD=true`, `GITHUB_ACTIONS=true`,
`GITHUB_REF=refs/tags/v*`; tested in `no-google-secret.test.mjs`). In release builds, the release job checks
that the ids and the secret are present (format only, never printed) before building. The secret reaches only
the desktop build step, as an environment variable. Development keeps the secret only in the git-ignored
`desktop/.env.local` for `npm run dev`. Local installer builds set
`MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET=unset` and can't connect Google Drive.
This check prevents accidents; it isn't a security boundary: the secret is not confidential once released.

### 6. Abuse and quota risk

- **Impersonation:** anyone can copy the client id and key and build an app that shows
  "HyperDrive" on the consent screen. The impact is limited:
  - the redirect is loopback, so a copycat still needs code on the victim's PC;
  - PKCE protects the code exchange.

  This risk is accepted, as for every open-source desktop OAuth app.
- **Shared quota:** all users share the project's Google Drive API quota and the Dropbox app's
  rate limits (per-app numbers **UNVERIFIED**). A copycat or a bug could exhaust them.
  Mitigations:
  - keep the existing bounded concurrency (8 global / 4 per account) and back-off on 429 and
    `Retry-After`;
  - no speculative prefetch (unchanged rule);
  - watch the quota pages in the Cloud and App consoles.
- **Rotation:** if a key is abused, the owner can rotate it. That needs a new app release, and
  old installs stop connecting. ADR 0012 (minimum supported version) is how users are told.
- **Policy:** Dropbox says "Use a single app key for each distinct app" (D4). Forks should use
  their own keys; CONTRIBUTING will say so.

## Implementation notes (Batch 14)

- Code: `desktop/src/main/accounts/`.
  - `oauth-config`: build-time ids; Google's Desktop client secret (required by Google, owner
    decision A of 2026-12-01; not confidential); none for Dropbox.
  - `oauth-loopback`: one-shot 127.0.0.1 listener; any port for Google, fixed ports for Dropbox
    (default 53682–53684).
  - `oauth-client`: exchange, refresh, identity, Dropbox revoke.
  - `account-store`: DPAPI-wrapped refresh tokens.
  - `account-manager`: the flow, the in-memory access tokens and the refresh logic.
  - `profile`: local profile id.
- **Google identity** comes from the ID token returned by the token endpoint. Its issuer, audience,
  expiry and nonce are checked; the signature is not, as OpenID Connect Core §3.1.3.7 allows for a
  token received directly from the token endpoint over TLS. It identifies the account only and is
  never used as an authorization.
- **Refresh after a rejection:** when the provider rejects a token, the agent's renewal request now
  carries `refresh: true`, so the app refreshes instead of handing back the same token.
- **Disconnect** always deletes the account's cached chunks (owner decision 4a). It still tears down
  the whole drive, as since Batch 8.
- **Metadata:** the agent lists folders and reads file details from the providers itself
  (`ProviderMetadata`, ported from the backend). App mounts are *direct* mounts carrying the account
  list. The backend-grant mount remains only for the unsupported backend and the fixture checks.
- **Not built in Batch 14:** "Remove all accounts from this PC" and uninstall cleanup (Batches 15
  and 17).

## Consequences

- Provider listing and metadata code moves into the agent (Java). It is ported from the backend's
  `GoogleDriveBrowser` / `DropboxBrowser`.
- The desktop loses the sign-in, onboarding, session and backend-health code paths for the
  released app.
- Tests need fake OAuth endpoints (authorize/token/revoke). The live round needs a real Google
  test user and a Dropbox development app with public clients and the loopback redirects
  registered.
- Security docs change: tokens move from the backend database to the user's PC (DPAPI), and the
  threat model loses the backend and gains "malware as the same user can use the tokens", which
  was already true for the session token.
