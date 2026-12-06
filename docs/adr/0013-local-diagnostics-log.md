# ADR 0013: Local diagnostics log and "Copy log for support"

- **Status:** **accepted** (Batch 17, 2026-12-06; owner: "go as recommended", option A).
- **Depends on:** [ADR 0009](0009-release-model-c-local-only.md) (no server; diagnostics local only),
  [ADR 0010](0010-local-sign-in-and-token-storage.md) (tokens never in logs)
- **Changes:** [local-agent.md](../local-agent.md) said "No log files". That stays true for the agent
  process itself; the app's main process now keeps one log.

## Context

Model C has no server, so there are no server logs. When something goes wrong on a user's PC, the
only evidence was the main-process console (invisible in an installed app) and 50 agent lines kept in
memory. Users need a safe way to hand a description of what happened to whoever helps them, without
HyperDrive uploading anything and without exposing tokens, file names or personal data.

## Decision

1. **One file, written by the Electron main process:** `%APPDATA%\HyperDrive\logs\hyperdrive.log`.
   The agent's stderr lines and the drive program's stderr lines reach it through main (the agent and
   the drive still write no files). One file is easier for a user to find and send than three.
2. **Rotation:** before a write would take the file past **5 MiB**, it becomes `hyperdrive.1.log`
   (older files shift to `.2`, `.3`; `.4` is never kept). At most 4 files, about **20 MiB**.
3. **Header** at the top of each file and of each support copy: HyperDrive, Electron and Node
   versions, Windows version and architecture, which providers this build supports, whether detailed
   logging is on. No user name, machine name, email or path.
4. **Content:** INFO by default: app start/close, background-service and drive state changes
   (state + error code), account changes as `provider status (code)` only, the agent's and drive's
   own lines (which never contain tokens, handles or file names by design), warnings. **Detailed
   logging** (Settings → Advanced) adds DEBUG lines (the agent's `perf` lines: sizes and timings) and
   applies at the next start; the developer variable `HYPERDRIVE_AGENT_LOG_LEVEL` still wins.
5. **Redaction, twice** (`desktop/src/main/diagnostics/redact.ts`): before a line is written and again
   when it is copied. It removes bearer values, Google/Dropbox token shapes, HyperDrive capabilities
   and handles, OAuth parameters (`code`, `state`, `code_verifier`, …), token-like JSON fields,
   names/emails/paths in JSON, email addresses, the Windows user name in `C:\Users\<name>`, anything
   after a `D:`–`Z:` drive root (the HyperDrive drive and chosen cache folders can name files), and any
   opaque value of 32+ characters. Over-redacting is accepted; leaking is not. Lines are capped at
   2,000 characters.
6. **"Copy log for support"** (Help → Report a problem): main reads the newest ≤ 2 MiB of log text
   (oldest file first), redacts every line again, adds a fresh header and puts it on the clipboard.
   The renderer gets only a line count; it never receives log text or a path. **"Open logs folder"**
   is opened by main. Nothing is uploaded; the user decides where to paste or attach it.
7. **Failure:** logging never breaks the app: writes are queued and errors are swallowed (the app
   carries on without a log).

## Alternatives considered

- **B: one file per process (app, agent, drive):** more files to find, rotate and send. Rejected.
- **Upload / crash reporter:** contradicts model C and needs a server. Rejected.
- **No file, console only:** invisible in an installed app. Rejected.

## Consequences

- The privacy notes list the log and how to remove it ([privacy-notes.md](../privacy-notes.md)).
- The uninstaller (Batch 18) must offer to delete `logs\` with the other local data.
- Redaction is pattern-based. A new kind of secret with an unusual shape would not be caught; the
  first line of defence stays "the code never logs secrets" (agent and drive by design, the main
  process by review). Tests: `desktop/src/main/diagnostics/log-file.test.ts`.
- The log is readable by the Windows user and by software running as that user, like the rest of
  `%APPDATA%`.
