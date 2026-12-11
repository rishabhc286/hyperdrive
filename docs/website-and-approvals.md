# Website scope and provider approvals (model C)

- **Status:** design (Batch 13). The pages are in `website/` since Batch 21 and the current steps and rules are in
  [launch-plan.md](launch-plan.md). No hosting, no domain bought.
- Related: [ADR 0009](adr/0009-release-model-c-local-only.md), [ADR 0010](adr/0010-local-sign-in-and-token-storage.md)
  (sources G1–G6 and D1–D4 are listed there).

## Pages the website needs

A static site is enough: no server code, no accounts, no analytics. Hosting choice is open; GitHub
Pages is one free option.

| Page | Content |
| --- | --- |
| **Home** | What HyperDrive is (read-only drive for Dropbox, and Google Drive in testing), screenshots, link to Download, Privacy and Terms. Google requires the privacy policy to be linked from the homepage (G4). |
| **Download** | Link to the GitHub Release, SHA-256 checksums and attestation note, system requirements (Windows 10/11 x64, WinFsp), "unsigned: SmartScreen will warn" with steps, install, upgrade and uninstall notes |
| **Privacy policy** | The data stays on the PC: tokens (DPAPI), cache (encrypted), metadata in memory. What goes to Google and Dropbox (their APIs) and to GitHub (update check: IP address only). No telemetry, no analytics. How to revoke access. Google API Services User Data Policy "Limited Use" statement. Contact address. |
| **Terms of use** | Free software under GPL-3.0, no warranty, read-only, the user's own provider terms apply |
| **Support / FAQ** | Common problems (WinFsp, SmartScreen, Google weekly reconnect while in testing), where local logs are, how to report a bug (GitHub issues; never post tokens), link to SECURITY.md |
| **Donate** (optional) | A link only. No feature is locked behind it, and the app doesn't show it |
| **Google Drive testing access** | How to ask to be added as a test user (invite-only while in Testing) |

## Google: what verification will need later

Google Drive stays in **Testing** for now: only listed test users, a 100-user cap, refresh tokens
that expire after 7 days, and an "unverified app" screen. To go public with `drive.readonly`, a
**restricted** scope (G3), these are needed:

- **A domain you own, verified in Google Search Console.** "The homepage must be hosted on a
  verified domain you own" (G4). A `github.io` address is not a domain the owner owns: this is an
  inference, not a quoted rule.
- **Homepage** on that domain, describing the app.
- **Privacy policy** on the same domain, linked from the homepage and the consent screen, and
  matching what the app does (G4).
- **Scope justification:** why `drive.readonly` and not a narrower scope.
  - `drive.file` is non-sensitive but only covers files the app created or the user picked, so it
    can't show a whole Drive. **Inference**; check again at verification time.
  - `drive.metadata.readonly` is also restricted (G3).
- **Demo video:** it "must show the end-to-end flow of your app including the OAuth grant
  process" with the consent screen and scopes (G4).
- **Security assessment (CASA):** required yearly for restricted scopes (G5).
  - The Drive page says: "If you store restricted scope data on servers (or transmit), then you
    must go through a security assessment" (G3).
  - Model C neither stores nor sends Drive data to a server. **Whether that exempts HyperDrive
    is UNVERIFIED.** The exemptions page (G6) lists no such case, and Google decides during
    review.
  - Cost and who pays: **UNVERIFIED**.
- **Limited Use** compliance (the Google API Services User Data Policy).

## Dropbox: what production approval will need

Dropbox is the main public provider. Facts from D4:

- **Development status** allows up to **500** linked users.
- At **50** linked users, the app has **two weeks** to get production approval, or new linking
  is **frozen**. Unlinking users doesn't unfreeze it. Review starts only at 50 users or more.
- **Required:**
  - an app icon (Branding tab);
  - compliance with Dropbox's branding guidelines and terms;
  - "a clear privacy policy that's specific to your app".
- **Least privilege:** review checks that the app doesn't ask for a broader permission than it
  needs. HyperDrive needs "Full Dropbox" to show the whole account. Justification: a read-only
  drive of all files, with scopes `account_info.read files.metadata.read files.content.read`.
- **Name:** it can't be changed after production approval, so pick the final name before
  applying.
- **Review time:** not stated (**UNVERIFIED**).
- **Not read in this batch:** the Dropbox branding guide and terms pages. Read them before
  applying.

**Practical consequence:** the privacy policy URL must exist **before the 50th Dropbox user**,
because there are only two weeks after that. So the website (at least Privacy and Terms) has to be
live before public Dropbox launch.

## Domain: now or later?

- Google verification needs a verified, owned domain, with the homepage and privacy policy on it.
- Dropbox needs a privacy policy URL before the 50-user mark. That URL could be on any host
  (**UNVERIFIED** whether Dropbox requires an owned domain).
- URLs on consent screens and approval forms are a pain to change later.

**Owner decision (2026-12-01): later.** The domain is bought **before the website goes public**
(that is, before the public Dropbox launch), not now. That keeps the cost at zero until it's
needed, and the same URLs then serve Google verification later.
