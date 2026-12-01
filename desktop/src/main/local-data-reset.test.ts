// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { removeAllLocalData, type LocalDataResetDeps } from './local-data-reset';

function deps(overrides: Partial<LocalDataResetDeps> = {}) {
  const steps: string[] = [];
  const base: LocalDataResetDeps = {
    unmountDrive: async () => void steps.push('unmount'),
    removeAccounts: async () => {
      steps.push('accounts');
      return { removedIds: ['a', 'b'], failedFiles: 0 };
    },
    dropAgentCredentials: async () => void steps.push('credentials'),
    endCache: async () => {
      steps.push('cache');
      return { agentReached: true, removed: 12, failed: 0 };
    },
    removeCacheKeys: async () => void steps.push('keys'),
    newProfile: async () => {
      steps.push('profile');
      return 'new-id';
    },
    cleanupLegacy: async () => void steps.push('legacy')
  };
  return { deps: { ...base, ...overrides }, steps };
}

describe('Remove all accounts from this PC (Batch 15)', () => {
  it('unmounts first, then forgets accounts, credentials, cache and key, then starts a new profile', async () => {
    const t = deps();
    expect(await removeAllLocalData(t.deps)).toEqual({
      accountsRemoved: 2,
      accountFilesFailed: 0,
      cacheFilesRemoved: 12,
      cacheFilesFailed: 0,
      agentReached: true,
      keysRemoved: true,
      profileReset: true
    });
    expect(t.steps).toEqual(['unmount', 'accounts', 'credentials', 'cache', 'keys', 'profile', 'legacy']);
  });

  it('keeps going when a step fails and reports it', async () => {
    const t = deps({
      unmountDrive: async () => Promise.reject(new Error('busy')),
      endCache: async () => Promise.reject(new Error('agent down')),
      removeCacheKeys: async () => Promise.reject(new Error('locked')),
      newProfile: async () => Promise.reject(new Error('disk'))
    });
    const result = await removeAllLocalData(t.deps);
    expect(result).toMatchObject({ accountsRemoved: 2, agentReached: false, cacheFilesRemoved: 0, keysRemoved: false, profileReset: false });
    expect(t.steps).toEqual(['accounts', 'credentials', 'legacy']);
  });
});
