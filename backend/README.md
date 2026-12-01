# HyperDrive backend (Spring Boot + PostgreSQL): **unsupported**

Since the release-model decision (model C, [ADR 0009](../docs/adr/0009-release-model-c-local-only.md),
owner decision 2026-12-01) HyperDrive runs entirely on the user's PC. Since **Batch 14** the desktop
app no longer uses this backend:
- the app connects Google Drive and Dropbox itself ([docs/sign-in.md](../docs/sign-in.md));
- the local agent lists folders straight from the providers.

This code stays in the repository and keeps building and passing its tests in CI. It is **not
shipped, not supported, and not a way to run the released app**. Whether to remove it later is an
open owner decision. The local agent still accepts the old backend-grant mount for the fixture checks
under `vfs/tests`; the app never uses it.

Historical documentation of how it worked: [docs/authentication.md](../docs/authentication.md),
[docs/architecture.md](../docs/architecture.md), [ADR 0002](../docs/adr/0002-provider-access-token-delegation.md),
[ADR 0004](../docs/adr/0004-vfs-transport-and-scoped-metadata-authorization.md).
