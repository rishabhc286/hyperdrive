// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { FilePage, StorageFile } from '../../shared/storage';
import { StorageManager, type AccountsPort, type FilesPort } from './storage-manager';
import { FilesError } from './read-coordinator';

const ACCOUNT = '6f1c2a8e-1b2c-4d3e-8f90-123456789abc';
const FILE: StorageFile = {
  providerFileId: 'file1',
  name: 'a.bin',
  kind: 'FILE',
  mimeType: null,
  sizeBytes: 1,
  modifiedAt: null,
  canDownload: true,
  directoryLocator: null,
  providerRevision: null,
  contentHash: null,
  contentHashAlgorithm: null,
  shortcutTargetId: null,
  shortcutTargetMimeType: null
};

function setup() {
  const accounts = {
    listAccounts: vi.fn(() => ({ ok: true as const, value: [] })),
    listProviders: vi.fn(() => ({ ok: true as const, value: [{ provider: 'DROPBOX' as const, available: true }] })),
    beginConnection: vi.fn(() => Promise.resolve({ ok: true as const, value: { transactionId: 't', expiresAt: 'x' } })),
    getConnectionStatus: vi.fn(() => ({ ok: false as const, error: 'not-found' as const })),
    cancelConnection: vi.fn(() => ({ ok: false as const, error: 'not-found' as const })),
    disconnect: vi.fn(() => Promise.resolve({ ok: true as const, value: null })),
    revokeAndDisconnect: vi.fn(() =>
      Promise.resolve({ ok: true as const, value: { revocation: 'confirmed' as const, reason: 'revoked', disconnected: true } })
    )
  } satisfies AccountsPort;
  const files = {
    listFiles: vi.fn<FilesPort['listFiles']>(() => Promise.resolve<FilePage>({ items: [FILE], continuation: null })),
    fileMetadata: vi.fn<FilesPort['fileMetadata']>(() => Promise.resolve(FILE))
  };
  const onAccountDisconnected = vi.fn(() => Promise.resolve());
  const manager = new StorageManager({ accounts, files, onAccountDisconnected });
  return { manager, accounts, files, onAccountDisconnected };
}

describe('StorageManager (Batch 14, model C)', () => {
  it('serves accounts, providers and connection attempts from the local account manager', async () => {
    const t = setup();
    expect(await t.manager.listAccounts()).toEqual({ ok: true, value: [] });
    expect(await t.manager.listProviders()).toEqual({ ok: true, value: [{ provider: 'DROPBOX', available: true }] });
    expect(await t.manager.beginConnection('DROPBOX')).toMatchObject({ ok: true });
    expect(t.accounts.beginConnection).toHaveBeenCalledWith('DROPBOX');
    expect(await t.manager.getConnectionStatus('t')).toEqual({ ok: false, error: 'not-found' });
    expect(await t.manager.cancelConnection('t')).toEqual({ ok: false, error: 'not-found' });
  });

  it('lists and reads metadata through the files port and maps its errors', async () => {
    const t = setup();
    expect(await t.manager.listFiles({ accountId: ACCOUNT, directory: '/a', continuation: 'c' })).toEqual({
      ok: true,
      value: { items: [FILE], continuation: null }
    });
    expect(t.files.listFiles).toHaveBeenCalledWith(ACCOUNT, '/a', 'c', expect.any(AbortSignal));
    t.files.fileMetadata.mockRejectedValueOnce(new FilesError('needs-reconnect'));
    expect(await t.manager.getFileMetadata(ACCOUNT, 'file1')).toEqual({ ok: false, error: 'needs-reconnect' });
    t.files.fileMetadata.mockRejectedValueOnce(new Error('boom'));
    expect(await t.manager.getFileMetadata(ACCOUNT, 'file1')).toEqual({ ok: false, error: 'unknown' });
  });

  it('disconnect aborts that account’s browsing, unlinks locally, then runs the cleanup hook', async () => {
    const t = setup();
    let seen: AbortSignal | undefined;
    t.files.listFiles.mockImplementationOnce((_a, _d, _c, signal) => {
      seen = signal;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    });
    const listing = t.manager.listFiles({ accountId: ACCOUNT });
    expect(await t.manager.disconnectAccount(ACCOUNT)).toEqual({ ok: true, value: null });
    expect(seen?.aborted).toBe(true);
    expect(await listing).toEqual({ ok: false, error: 'cancelled' });
    expect(t.accounts.disconnect).toHaveBeenCalledWith(ACCOUNT);
    expect(t.onAccountDisconnected).toHaveBeenCalledWith(ACCOUNT);
    expect(t.accounts.revokeAndDisconnect).not.toHaveBeenCalled(); // ordinary disconnect never revokes
  });

  it('revoke-and-disconnect cleans up locally, except when revocation is unsupported (Google)', async () => {
    const t = setup();
    expect(await t.manager.revokeAndDisconnect(ACCOUNT)).toMatchObject({ ok: true, value: { revocation: 'confirmed' } });
    expect(t.onAccountDisconnected).toHaveBeenCalledTimes(1);

    t.accounts.revokeAndDisconnect.mockResolvedValueOnce({ ok: false, error: 'revocation-unsupported' } as never);
    expect(await t.manager.revokeAndDisconnect(ACCOUNT)).toEqual({ ok: false, error: 'revocation-unsupported' });
    expect(t.onAccountDisconnected).toHaveBeenCalledTimes(1);
  });
});
