## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## How it was verified

<!-- Label each item: mock (unit/integration), fixture (real mount, fake provider), live (real
Google Drive / Dropbox), or CI. Say what was NOT run. -->

- [ ] CI is green (backend, agent, desktop, vfs, security, CodeQL)
- [ ] Local checks for the parts I changed (see CONTRIBUTING.md)
- [ ] Mounted-drive / live-provider checks, if the read path changed: ...

## Checklist

- [ ] Read-only product: no cloud writes, no pending-write code
- [ ] No secrets, tokens, provider data, test media or `.env` files in the diff, logs or screenshots
- [ ] Cache rules unchanged (or an ADR explains the change)
- [ ] Docs updated (`docs/`, ADR if a design rule changed)
- [ ] GPL-3.0-only compatible dependencies
