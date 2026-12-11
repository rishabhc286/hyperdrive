# ADR 0012: Manual update check

- **Status:** **implemented** in Batch 20 (2026-12-10). Differences: "Check now" is in Settings → Updates (there is no About
  section there); links must be inside `/releases` (stricter than below); automatic checks run only in installed builds;
  the website mirror isn't built. Code: `desktop/src/main/updates/`, `tools/make-version-file.mjs`.
- **Depends on:** [ADR 0009](0009-release-model-c-local-only.md) (manual updates, GitHub Releases,
  static website)

## Context

The first release is unsigned and has no auto-update. Users need to learn that a newer version
exists, and especially when their version is too old to keep working, for example after a key
rotation (ADR 0010) or a security fix. There's no HyperDrive server to ask.

## Decision (proposed)

### Where the version file lives

**Recommended: a `version.json` asset attached to every GitHub Release**, read from
`https://github.com/rishabhc286/hyperdrive/releases/latest/download/version.json`.

- It is a plain download URL, not the GitHub REST API, so the API's 60 requests/hour limit for
  unauthenticated clients doesn't apply. That the download URL has no comparable limit is an
  assumption: **UNVERIFIED**.
- It needs no domain or hosting, and it is produced by the existing release workflow, next to
  `SHA256SUMS.txt` and the attestations.
- "latest" skips drafts and pre-releases on GitHub's side, which is what we want.

Once the website exists, it may mirror the same file at `https://<domain>/version.json`. The app
then tries the website first and GitHub second. That is optional and needs the domain decision.

### File format

```json
{
  "schema": 1,
  "latest": "0.2.0",
  "minimumSupported": "0.1.0",
  "downloadPage": "https://github.com/rishabhc286/hyperdrive/releases/latest",
  "releaseNotes": "https://github.com/rishabhc286/hyperdrive/releases/tag/v0.2.0",
  "publishedAt": "2027-01-15"
}
```

- Versions are strict `MAJOR.MINOR.PATCH`, compared numerically. Anything else is ignored.
- `downloadPage` and `releaseNotes` are opened only if they start with
  `https://github.com/rishabhc286/hyperdrive/` or, later, the website's exact origin. Any other
  link is dropped, so a tampered file can't send users to a fake download.
- The release workflow generates the file from the tag. `minimumSupported` comes from a file in
  the repo that the owner changes on purpose.

### App behaviour

- The app checks once at start (after 30 s), then every 24 h while running. It checks only if
  "Check for updates" is on (default **on**, a setting).
- The request is a plain HTTPS GET with no identifiers, cookies or telemetry. The User-Agent is
  `HyperDrive/<version>`. GitHub sees the IP address, as for any download; the privacy policy
  says so.
- **Newer version available:** a dismissible banner, "HyperDrive X is available", with a button
  that opens the download page in the browser. Nothing downloads automatically.
- **Below `minimumSupported`:** a persistent warning that this version is no longer supported,
  with the reason from the release notes. **Owner decision (2026-12-01): warn, don't block.** The
  drive keeps working unless the provider itself stops accepting the old key.
- **Failures** (offline, 404, bad JSON) are silent. They are logged locally at debug level, and
  the next check runs normally.
- A manual **Check now** button sits in Settings → About.

### Integrity

The file is not signed (the first release is unsigned). The protections are HTTPS to GitHub and
the link allowlist above. The worst case for a tampered file is a false "update available" banner
that points to the real release page. The installer's integrity remains the job of
`SHA256SUMS.txt`, the attestations and, later, code signing.

## Consequences

- `release.yml` gains a step that writes `version.json` (a later batch, not this one).
- The desktop gains a small update checker with tests (fake responses for valid, newer, old,
  malformed and foreign-link cases).
