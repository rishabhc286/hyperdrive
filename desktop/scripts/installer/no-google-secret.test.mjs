// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { googleSecretAllowed } from './no-google-secret.mjs';

describe('Google client secret only in release builds (ADR 0010, owner decision 2026-12-06)', () => {
  it('is allowed only for the release workflow running in GitHub Actions on a v* tag', () => {
    const release = { HYPERDRIVE_RELEASE_BUILD: 'true', GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/tags/v0.1.0' };
    expect(googleSecretAllowed(release)).toBe(true);
    expect(googleSecretAllowed({})).toBe(false); // local build
    expect(googleSecretAllowed({ HYPERDRIVE_RELEASE_BUILD: 'true' })).toBe(false); // local, flag set by hand
    expect(googleSecretAllowed({ ...release, HYPERDRIVE_RELEASE_BUILD: 'false' })).toBe(false); // PR or manual run
    expect(googleSecretAllowed({ ...release, GITHUB_REF: 'refs/pull/7/merge' })).toBe(false);
    expect(googleSecretAllowed({ ...release, GITHUB_REF: 'refs/heads/main' })).toBe(false);
    expect(googleSecretAllowed({ ...release, GITHUB_ACTIONS: undefined })).toBe(false);
  });
});
