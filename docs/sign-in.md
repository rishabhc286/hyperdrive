# Connecting Google Drive and Dropbox (model C, Batch 14)

HyperDrive has no server and no HyperDrive account. The desktop app connects your Google Drive and
Dropbox accounts **directly**, and everything stays on this PC. Design and sources:
[ADR 0010](adr/0010-local-sign-in-and-token-storage.md); release model: [ADR 0009](adr/0009-release-model-c-local-only.md).

## How it works

1. **Connect** on *Accounts* (or in step 1 on *Home* the first time) opens your default browser on the provider's own consent page.
   - PKCE with `S256` and a random `state` for every attempt; Google also gets a random `nonce`.
   - The verifier, state and code exist only in the app's memory for that attempt.
2. The browser returns to a **one-shot listener on 127.0.0.1**.
   - Google: any free port.
   - Dropbox: the first free port of a fixed list, because Dropbox needs the exact redirect address
     registered.
   - The listener accepts exactly one request with the right path, host and `state`, then closes.
     Wrong requests are refused without ending the attempt. It times out after 5 minutes.
3. The **main process** (never the screen) swaps the code for tokens with PKCE.
   - Dropbox: no client secret.
   - Google: also the Desktop client's secret. Google requires it (found live 2026-12-01), and for
     installed apps Google documents it as not confidential, so it is built into the app (owner
     decision A). It is sent only to Google's token endpoint and never logged.
4. The account is identified by its stable provider id: Google's OIDC `sub` from the ID token, whose
   issuer, audience, expiry and nonce are checked; Dropbox's `account_id`. Never the email.
5. The **refresh token** is stored wrapped with Windows DPAPI (Electron `safeStorage`) in
   `%APPDATA%\HyperDrive\accounts\<hash>.json`. **Access tokens stay in memory only.**
6. When the agent needs to read, the main process hands it a short-lived access token over the
   authenticated local channel.
   - The token is refreshed when less than 5 minutes are left, or at once when Google or Dropbox
     rejected the last one (the agent says so).
   - The agent lists folders and file details straight from Google and Dropbox (no backend).
7. **Disconnect** (local only):
   - deletes the stored access;
   - stops this account's reads and unmounts the drive;
   - **always** deletes this account's cached file data.

   Nothing is sent to the provider.
8. **Revoke access…** (Dropbox only, separate and confirmed) asks Dropbox to revoke the connection
   (`auth/token/revoke`), then disconnects locally.
   - **Google revoke is manual**: the app shows how to remove access at
     myaccount.google.com/permissions (owner decision, 2026-12-01).
9. **Google in Testing status**: Google ends the access about every 7 days. The account then
   shows *Needs reconnect* with that explanation. The same happens when you remove the access in your
   Google or Dropbox account.

Never logged: tokens, codes, verifiers, `state` or `nonce`. The sign-in module writes nothing to the
console. A unit test checks the source for console calls, and checks that no secret value is ever
printed in any connect, refresh, disconnect or revoke flow
(`desktop/src/main/accounts/account-manager.test.ts`).

## Build-time configuration

Set these when building or running the desktop (environment variables, or an untracked
`desktop/.env.local`; see `desktop/.env.example`). The ids are public. Google's Desktop client
secret is built into the app too; Google treats it as not confidential, but keep it out of git and
chat anyway. No Dropbox secret is used.

| Variable | Value |
| --- | --- |
| `MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID` | OAuth client id of a Google **"Desktop app"** client (`…apps.googleusercontent.com`) |
| `MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET` | That Desktop client's secret (Google requires it). Without it, Google sign-in stops with "refused this build's sign-in setup". Only in `.env.local` for development; installers get it only in release builds, from the repository secret (ADR 0010 §5, [installer.md](installer.md)) |
| `MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY` | Dropbox app key |
| `MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS` | Optional; default `53682,53683,53684` |
| `MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST` | Optional: `127.0.0.1` (default) or `localhost` |

A provider without a valid id shows "Not available in this build".

### Provider console setup (owner, once)

**Google Cloud Console** (project "HyperDrive dev", OAuth consent screen stays in Testing):
1. *APIs & Services → Credentials → Create credentials → OAuth client ID → Application type: **Desktop
   app***. Copy its **client ID**.
   - Also copy its **client secret** into `MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET` (Google requires
     it). Never paste it into chats, issues or git.
2. No redirect URI needs registering: Desktop clients accept loopback redirects (ADR 0010 source G1).
3. Scopes on the consent screen: `openid`, `email`, `profile`,
   `https://www.googleapis.com/auth/drive.readonly`.
4. Test users: every Google account that will connect.

**Dropbox App Console** (the development app):
1. *Settings → OAuth 2 → Allow public clients (Implicit Grant & PKCE)*: **Allow**.
2. *Redirect URIs*: add exactly `http://127.0.0.1:53682/callback`,
   `http://127.0.0.1:53683/callback` and `http://127.0.0.1:53684/callback`.
   - If the console refuses `127.0.0.1`, use `http://localhost:<port>/callback` instead and set
     `MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST=localhost`.
3. *Permissions*: `account_info.read`, `files.metadata.read`, `files.content.read`.
4. Copy the **App key**. Don't use the app secret.

## Live results

First live run on 2026-12-01 (owner's PC, development build; results as reported by the owner):

| Step | Result |
| --- | --- |
| 6 Connect Google Drive, **without** the client secret | **Failed live**: Google's token endpoint answered "client secret is missing"; the app stopped with "refused this build's sign-in setup" as designed. Owner decision A: build in the Desktop client's secret |
| 6 Connect Google Drive, with the secret | **Passed live** |
| 2 Connect Dropbox (127.0.0.1 redirects, PKCE, no secret) | **Passed live**: so Dropbox accepts the `127.0.0.1` redirects and returns a refresh token with PKCE |
| 3/5 Browse, mount H:, open files (incl. a video in VLC) | First try **Failed live**: every open on the new direct mount hit an agent `NullPointerException` (a backend-grant expiry check that direct mounts don't have). Fixed (`VfsReadService.requireActive`, test `DirectMountApiTest.directMountOpensAndReadsFilesFromBothProviders`); after the fix **Passed live** |
| 1, 4, 7–16 | Not executed one by one (the owner reported "everything working"); still to run, especially 12–14 (Disconnect, Dropbox revoke, Google manual revoke) and 16 (7-day expiry) |

2026-12-06 (owner's PC):

| Step | Result |
| --- | --- |
| 12 Dropbox → Disconnect | **Passed live** (owner: drive turned off, account gone, HyperDrive still listed at Dropbox) |
| 13 Connect Dropbox again → Revoke access | The owner's first run (10:48 UTC) only reconnected; the revoke itself was not run (no revoke in the log, the account kept working). Re-run by Claude at 12:19 UTC through the app's own API (packaged build): result `revocation: confirmed, reason: revoked, disconnected: true`, account removed from the app, so the app shows "Dropbox confirmed that HyperDrive's access was removed. Dropbox was disconnected and its saved access was deleted from this PC." **Passed live** for the app side; the owner still has to check that HyperDrive is gone from Dropbox's *Connected apps* page, then reconnect Dropbox |

## Manual test checklist: live sign-in (CI can't do this)

Label every result *Passed live* / *Failed* / *Not executed*. Use only the
`HyperDrive-test-files` folders. Start the app with `npm run dev` from `desktop` and the variables
above. **No backend and no Docker are needed.**

| # | Step | Expected |
| --- | --- | --- |
| 1 | Open the app | Opens straight into Home ("Welcome to HyperDrive" with 3 steps when no account is connected). No sign-in screen and no "Backend" card. Both Connect buttons are enabled |
| 2 | **Connect Dropbox**, approve in the browser | The browser page says "Almost done"; the account appears as *Connected* with your Dropbox name |
| 3 | Files → the Dropbox account → `HyperDrive-test-files\HD-Test` | Files listed, with sizes |
| 4 | **Verify file read** on a test file twice | SHA-256 equals `SHA256-manifest.txt`; second read is a cache hit (Dropbox) |
| 5 | Turn on drive H: (Home), open `H:\<Dropbox account>\HyperDrive-test-files\HD-Test\` and copy a file out | Copy matches the manifest |
| 6 | **Connect Google Drive** with a test user, approve (keep the Drive permission ticked) | Account appears; browsing and Verify read work (Google: cached after a version check since Batch 25) |
| 7 | Connect Google again, **untick** the Drive permission | "Google Drive access wasn’t granted…", nothing added |
| 8 | Start a connection, then **Cancel** in the app | Shows cancelled; finishing in the browser afterwards adds nothing |
| 9 | Start a connection and **deny** in the browser | "Access wasn’t allowed…" |
| 10 | Restart the app | Accounts still listed; browsing works (tokens refreshed from the DPAPI store) |
| 11 | Check `%APPDATA%\HyperDrive\accounts\*.json` in Notepad | No readable token: only a long base64 `sealedRefreshToken` |
| 12 | Dropbox → **Disconnect** | Drive unmounts; account gone; its cache entries gone; Dropbox's *Connected apps* page still lists HyperDrive (local only) |
| 13 | Connect Dropbox again → **Revoke access…** → confirm | "Dropbox confirmed…"; HyperDrive gone from Dropbox's *Connected apps* page |
| 14 | Remove HyperDrive at myaccount.google.com/permissions, then browse the Google account | The account turns *Needs reconnect* with the 7-day/removed explanation; **Reconnect** fixes it |
| 15 | Search the `npm run dev` console output for `ya29.`, `sl.`, `code=`, `state=` | Nothing found |
| 16 | (Later, after about 7 days) | Google shows *Needs reconnect* by itself (Testing-mode expiry) |

**Known points this checklist settles** (results above, under [Live results](#live-results)):
- step 6: **settled 2026-12-01 (failed live without the secret):** Google's token endpoint refuses a
  Desktop client without its secret ("client secret is missing"). Owner decision A: the secret is
  built in. Re-run step 6 with it;
- step 2: whether Dropbox accepts the `127.0.0.1` redirects;
- step 2: whether PKCE with `token_access_type=offline` returns a refresh token (the app refuses to
  connect without one).
