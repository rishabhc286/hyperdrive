# Launch plan: from the beta to a public release (Batches 19–24)

Written 2026-12-10. What is built is in [roadmap.md](roadmap.md); this page lists what is left, in order. **Owner** =
only the owner can do it (money, accounts, sign-ins, publishing).

| # | Step | Who | Batch |
| --- | --- | --- | --- |
| 1 | Fix the release settings after v0.1.0: variables correct, logs of runs 48124148491 and 48137466916 deleted, Google client secret replaced, v0.1.0 marked pre-release | Owner | – |
| 2 | Merge the open work, tag and publish v0.1.1 | Owner + Claude | 20 |
| 3 | Test v0.1.1 on a clean PC: [section 1](#1-clean-pc-test-batch-20) | Owner | 20 |
| 4 | Buy the domain, put the website on it: [section 2](#2-domain-and-website-batches-19-and-21) | Owner | 19, 21 |
| 5 | Closed beta: [section 3](#3-closed-beta-batch-22) | Owner | 22 |
| 6 | Google verification: [section 4](#4-google-verification-batch-23). Start as soon as 4 is done: it takes longest | Owner | 23 |
| 7 | Dropbox production approval, after 50 linked users: [section 5](#5-dropbox-production-approval-batch-23) | Owner | 23 |
| 8 | Public launch: [section 6](#6-public-launch-batch-24) | Owner | 24 |

## 1. Clean-PC test (Batch 20)

A PC where HyperDrive, WinFsp and Java were never installed. Windows Sandbox isn't in Windows Home, so use a friend's PC or a
virtual machine. Use test files only. Label each result *Passed live* / *Failed* / *Not executed*.

| # | Step | Expected |
| --- | --- | --- |
| C1 | Installer steps I1–I3 and I5–I8 of [installer-checklist.md](installer-checklist.md) | As listed there |
| C2 | Connect **Google Drive** (a test user) | Connected. This is what v0.1.0 probably got wrong: don't share a release before it passes |
| C3 | Connect **Dropbox** | Connected |
| C4 | Turn on the drive, open a PDF and a video from each account | They open |
| C5 | Restart Windows, open HyperDrive, turn on the drive | Accounts still connected, files open |
| C6 | Settings → Updates → **Check now** | "HyperDrive is up to date." (works once a release with `version.json` is published as *latest*) |
| C7 | Turn off the internet, then **Check now** | "couldn't check for updates"; nothing else breaks |
| C8 | When the next version is published: start the old one and wait a minute | "HyperDrive X is available"; the button opens the GitHub release page |
| C9 | Uninstall: I12 of the installer checklist | Nothing left behind |

Repeat C1–C4 on Windows 10 if the first PC has Windows 11.

## 2. Domain and website (Batches 19 and 21)

The site is in [`website/`](../website): five plain pages, no scripts, cookies or outside files.

1. Pick the final name first: Dropbox doesn't allow a name change after production approval.
2. Buy the domain. Any registrar works; turn on auto-renew and WHOIS privacy.
3. Create a contact address on it (for example `support@…`). It becomes public, so not a personal one.
4. Replace every `OWNER-TODO` in `website/` (contact address, dates) and the contact in `SECURITY.md`, then run
   `node tools/check-website.mjs --publish`. It must report 0 problems.
5. Host the folder. GitHub Pages is free; its custom-domain setting says which DNS records to add. Turn on HTTPS.
6. Verify the domain in Google Search Console with the Google account that owns the Cloud project.

Read the privacy policy and terms before publishing: they speak for the owner, and they are not legal advice.

## 3. Closed beta (Batch 22)

- **Who:** 5–20 people, on different PCs, at least two on Windows 10. Google testers must be added by address in the Cloud
  console (Audience → Test users, 100 at most).
- **Start when:** C1–C5 pass.
- **How long:** two weeks, so that everyone meets Google's weekly reconnect at least once.
- **Send them:** the release link and [beta-install.md](beta-install.md).

Message to send:

> Hi! I made a Windows app that shows Google Drive and Dropbox as one drive in File Explorer. Would you try it for two weeks?
> It can only read your files, never change them, and everything stays on your PC. Windows will warn that the installer is
> unsigned; that's expected. If you want Google Drive, send me the Gmail address to add. Instructions: (link)

Ask after two days and after two weeks:

1. Did it install without help? If not, where did you get stuck?
2. Which accounts did you connect, and did it work the first time?
3. Did any file not open, or open slowly? Which kind and roughly how big?
4. Did anything surprise or worry you?
5. Do you still use it?

**Go on to launch when:** 5 or more people used it for two weeks; nobody lost data or saw someone else's; installing and
connecting worked for at least 9 in 10; every crash and failed install is fixed or explained.

## 4. Google verification (Batch 23)

Rules read 2026-12-10: [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification),
[exceptions](https://support.google.com/cloud/answer/13464323),
[Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).

- **Security assessment (CASA):** required if an app can "access data from or through a third-party server" or stores or
  sends the data on servers. HyperDrive has no server, so it probably isn't required. **No page says so for desktop apps**:
  Google decides. A search result gave USD 500–4,500 a year for those who need it (not checked).
- **Under 100 users:** "Limited Audience apps" may stay unverified, with a warning screen. So the closed beta needs no
  verification.
- **Worth asking Google:** the weekly reconnect comes from the *Testing* status. Whether publishing to *In production*
  without verification ends it isn't stated on these pages.

Checklist:

- [ ] A separate Cloud project for releases (decided in Batch 11; see [google-drive.md](google-drive.md)), with a new Desktop client. Changing the
      client id means everyone reconnects, so do it before the closed beta if possible.
- [ ] Website live on the owned, verified domain; homepage links to the privacy policy.
- [ ] Consent screen: name, logo, support address, homepage and privacy links, only the four scopes the app uses.
- [ ] Brand verification published. Google's page says to publish it within 7 days of "Ready to publish".
- [ ] Demo video, unlisted on YouTube: consent screen in English, app name, client id in the address bar, each scope in use.
      `brag.mp4` isn't suitable: it is a marketing video.
- [ ] Application type: choose what fits a tool that gives local access to the user's own files. The Drive page lists "Backup
      and sync: platform-specific … apps that provide local sync". HyperDrive doesn't sync, so describe it exactly.

Text for "why are narrower scopes not enough?":

> HyperDrive is an open-source Windows app that shows the user's own Google Drive as a read-only drive in File Explorer. The
> user browses all their existing folders and opens any file with any Windows program. drive.file covers only files that the
> app created or that the user picked one at a time, so existing folders would be empty. drive.metadata.readonly can list
> files but not open them. HyperDrive never writes to Drive, so it asks for drive.readonly and not drive. Files go straight
> from Google to the user's PC; HyperDrive has no server. Refresh tokens are encrypted on the PC with Windows DPAPI.

## 5. Dropbox production approval (Batch 23)

Rules: [developer guide](https://www.dropbox.com/developers/reference/developer-guide). Dropbox reviews an app only after 50
linked users. From then there are two weeks before **new users are blocked**, and unlinking people doesn't undo that. So have
everything ready before user 40.

- [ ] Final app name and icon (Branding tab of the app console).
- [ ] Privacy policy URL.
- [ ] The app follows Dropbox's branding guide and terms. **Not read yet.** Note that the app and website screenshot draw
      marks that resemble the Google Drive and Dropbox logos; check both companies' rules for using them.
- [ ] Only these scopes: `account_info.read`, `files.metadata.read`, `files.content.read`.

Text for "how does your app use the API?":

> HyperDrive is an open-source Windows app that shows the user's Dropbox as a read-only drive in File Explorer. It signs in
> with OAuth (PKCE, loopback redirect), lists folders with files/list_folder and reads byte ranges with files/download when
> the user opens a file. It needs Full Dropbox access because the user browses all of their existing files. It never writes.
> It runs on the user's PC and has no server.

## 6. Public launch (Batch 24)

Launch with Dropbox public. Google Drive can stay invite-only if verification isn't finished.

- [ ] Closed beta passed (section 3).
- [ ] Website live; `node tools/check-website.mjs --publish` passes.
- [ ] CI, Security and CodeQL green on `main`; no open High or Critical findings.
- [ ] Versions raised, `tools/minimum-supported-version.txt` checked, `docs/beta-install.md` and README match.
- [ ] Tag pushed; the Release workflow is green; the draft has `HyperDrive-Setup-<version>.exe`, `version.json` and `SHA256SUMS.txt`.
- [ ] Draft installer: C1–C4 pass **before** publishing.
- [ ] Publish as *latest*, not pre-release: the update check reads only the latest release.
- [ ] Private vulnerability reporting on in GitHub's settings.
- [ ] For the first week: read new issues daily and watch the number of linked Dropbox users.

**If a release is bad:** mark it pre-release (downloads and the update check go back to the one before), fix, and publish a
higher version. If old versions must not be used, raise `tools/minimum-supported-version.txt` in the fixed one.

Code signing would remove the SmartScreen warning. It costs money every year; see [installer.md](installer.md).
