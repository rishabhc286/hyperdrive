# Contributing to HyperDrive

HyperDrive is GPL-3.0-only. By contributing you agree that your contribution is licensed under
GPL-3.0-only. The first release is **read-only**: changes that write to a cloud provider won't be
accepted without a design discussion first.

## Ground rules

- Never commit secrets, tokens, `.env` files, cache files, test media or personal cloud data.
  `node tools/secret-scan.mjs .` scans the tree and history (names only, never values).
- Don't loosen cache eligibility, version checks or authorization to make a test pass.
- Design rule changes need an ADR in `docs/adr/`.
- Say how you verified a change: **mock** (unit/integration), **fixture** (real mount, fake
  provider), **live** (real Google Drive / Dropbox), or **CI**.

## Prerequisites (Windows 11 x64)

- JDK 21+ (CI uses Temurin 21), Node.js 22.12+ (CI uses 24), Docker Desktop (backend tests)
- Visual Studio 2022 Build Tools (C++ workload, bundled CMake/Ninja) and WinFsp 2.1 with the
  Developer feature (virtual drive)
- Optional: VLC, Edge (app-compatibility checks)

## Run the tests locally (the same steps CI runs)

```powershell
cd backend;  .\mvnw.cmd verify          # starts its own PostgreSQL with Testcontainers (Docker)
cd agent;    .\mvnw.cmd verify          # close a running HyperDrive app first (it locks the jar)
cd desktop;  npm ci; npm run lint; npm run typecheck; npx vitest run; npm run build
cd vfs;      .\build.cmd                # PowerShell; MSVC build + native unit tests
```

Backend against an existing database instead of Testcontainers (what CI does with a service
container): set `HYPERDRIVE_TEST_DB_URL` (JDBC URL), `HYPERDRIVE_TEST_DB_USER` and optionally
`HYPERDRIVE_TEST_DB_PASSWORD`. Use a throwaway database: the tests write to it.

Security checks:

```powershell
cd backend; .\mvnw.cmd -q dependency:list -DincludeScope=runtime -DoutputFile=$env:TEMP\deps-backend.txt; cd ..
cd agent;   .\mvnw.cmd -q dependency:list -DincludeScope=runtime -DoutputFile=$env:TEMP\deps-agent.txt; cd ..
node tools\osv-check.mjs --fail-on=HIGH $env:TEMP\deps-backend.txt $env:TEMP\deps-agent.txt
node tools\license-check.mjs --strict desktop $env:TEMP\deps-backend.txt $env:TEMP\deps-agent.txt
node tools\secret-scan.mjs .
cd desktop; npm audit --audit-level=high
```

## Checks CI can't run (please run them for read-path changes)

Real-mount checks with the TEST-ONLY fixture provider (need the WinFsp driver and a free drive
letter) and live checks with real accounts are listed in [docs/ci.md](docs/ci.md) and
[docs/live-verification.md](docs/live-verification.md).

## Pull requests

Use the template, keep changes focused, and update the docs you touched. CI must be green.
