# Write support (future): placeholder

- **Status:** **placeholder only** (Batch 13, 2026-12-01). Not designed, not scheduled. The drive
  stays **read-only** and HyperDrive makes no cloud writes.
- Planned order (owner, 2026-12-01): **upload-only first** (new files), then overwrite, rename and
  delete.

## Scope and approval impact (to be checked again before design)

Source codes (G3, G5, D4) refer to the list in
[ADR 0010](adr/0010-local-sign-in-and-token-storage.md#sources-official-documentation-read-2026-12-01).

| Provider | Today (read-only) | Upload-only would add | Overwrite/rename/delete would add | Approval impact |
| --- | --- | --- | --- | --- |
| **Dropbox** | `account_info.read files.metadata.read files.content.read` | `files.content.write` | `files.content.write` (rename and delete may also need `files.metadata.write`: **UNVERIFIED**) | Adding scopes changes what users consent to: existing users must re-authorize. A production app's scope change likely needs another review (**UNVERIFIED**; check D4 and the App Console at the time). |
| **Google Drive** | `drive.readonly` (restricted) | Uploads could use `drive.file` (non-sensitive; covers only files the app creates). Whether `drive.file` may create files in folders the app didn't create is **UNVERIFIED**. | Changing existing files needs `drive` (**restricted**) | Upload with `drive.file` would not add a restricted scope. Full `drive` keeps the restricted-scope verification and yearly assessment (G3, G5). Any new scope means re-consent and a verification update. |

## Questions a future design must answer

- Conflict rules (provider revision changed meanwhile), partial uploads, retries, and how the
  read cache is invalidated.
- Windows semantics (save-as-temp-then-rename, locks, Office/Explorer behaviour) against WinFsp.
- Whether writes are queued offline (would change "data only flows on user action").
- Threat model changes: a bug could now destroy cloud data, not only read it.
- Separate opt-in per account, off by default.
