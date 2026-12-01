// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { VirtualDrivePrerequisite } from '../../shared/vfs';
import type { MountRequest, VfsEvent } from './vfs-manager';
import { VfsMountError } from './vfs-manager';
import { parseActivity, readIssueFor, VirtualDriveCoordinator, type VirtualDriveDeps } from './virtual-drive';

const USER = '22222222-3333-4444-8555-666666666666';
const CAP = `hdv_${'C'.repeat(43)}`;
const ACCOUNTS = [
  { id: '11111111-2222-4333-8444-555555555555', provider: 'DROPBOX' as const, rootType: 'USER' as const, status: 'CONNECTED' as const }
];
const enc = new TextEncoder();

function setup(overrides: Partial<VirtualDriveDeps> = {}) {
  let user: string | null = USER;
  let prerequisite: VirtualDrivePrerequisite | null = null;
  let generation = 0;
  const listeners: ((e: VfsEvent) => void)[] = [];
  let running = false;
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const vfs = {
    mount: vi.fn(async (request: MountRequest) => {
      void request;
      running = true;
    }),
    unmount: vi.fn(async () => {
      running = false;
    }),
    isRunning: () => running,
    onEvent: (l: (e: VfsEvent) => void) => {
      listeners.push(l);
      return () => undefined;
    }
  };
  const agent = {
    loopbackPort: vi.fn(() => 51234 as number | null),
    instanceId: vi.fn(() => 'inst-1' as string | null),
    post: vi.fn(async (path: string, body: unknown) => {
      posts.push({ path, body: body as Record<string, unknown> });
      if (path === '/local/v1/vfs/mount') {
        generation++;
        return { status: 201, body: enc.encode(JSON.stringify({ generation, capability: CAP })) };
      }
      return { status: 200, body: enc.encode('{}') };
    })
  };
  const mountAccounts = vi.fn(() => ACCOUNTS.map((a) => ({ ...a })));
  let saved = 'H';
  const deps: VirtualDriveDeps = {
    vfs,
    prerequisite: () => prerequisite,
    agent,
    mountAccounts,
    currentUserId: () => user,
    hasConnectedAccounts: async () => true,
    driveLetterInUse: () => false,
    settings: { load: async () => saved, save: async (l) => void (saved = l) },
    ...overrides
  };
  const drive = new VirtualDriveCoordinator(deps);
  return {
    drive,
    vfs,
    agent,
    posts,
    mountAccounts,
    setUser: (u: string | null) => (user = u),
    setPrerequisite: (p: VirtualDrivePrerequisite | null) => (prerequisite = p),
    emitVfs: (e: VfsEvent) => listeners.forEach((l) => l(e))
  };
}

describe('VirtualDriveCoordinator', () => {
  it('announces a new status when the agent becomes ready or the user signs in after startup', async () => {
    const t = setup();
    t.setPrerequisite('agent-unavailable'); // app just started: the agent isn't ready yet
    t.setUser(null);
    const seen: string[] = [];
    t.drive.onChange((s) => seen.push(s.state));
    expect((await t.drive.status()).state).toBe('prerequisite-missing');
    t.setPrerequisite(null); // agent ready
    t.drive.refresh();
    await vi.waitFor(() => expect(seen).toEqual(['signed-out']));
    t.setUser(USER); // session restored
    t.drive.refresh();
    await vi.waitFor(() => expect(seen).toEqual(['signed-out', 'ready']));
  });

  it('mounts directly with the connected accounts (no backend grant) and never exposes the capability', async () => {
    const t = setup();
    const status = await t.drive.mount();
    expect(status).toMatchObject({ state: 'mounted', driveLetter: 'H', phase: 'mounted', error: null });
    expect(t.posts[0]).toEqual({ path: '/local/v1/vfs/mount', body: { userId: USER, accounts: ACCOUNTS } });
    expect(t.vfs.mount).toHaveBeenCalledWith({ agentPort: 51234, capability: CAP, driveLetter: 'H' });
    expect(JSON.stringify(status)).not.toMatch(/hdv_|hdm_|51234/);
    expect(t.drive.mountedRoot()).toBe('H:\\');
  });

  it('refuses an occupied drive letter before issuing anything', async () => {
    const t = setup({ driveLetterInUse: () => true });
    const status = await t.drive.mount();
    expect(status).toMatchObject({ state: 'failed', error: 'drive-letter-in-use' });
    expect(t.mountAccounts).not.toHaveBeenCalled();
    expect(t.vfs.mount).not.toHaveBeenCalled();
    expect(t.drive.mountedRoot()).toBeNull();
  });

  it('cleans up the capability when the native mount fails', async () => {
    const t = setup();
    t.vfs.mount.mockRejectedValueOnce(new VfsMountError('startup-timeout'));
    const status = await t.drive.mount();
    expect(status).toMatchObject({ state: 'failed', error: 'startup-timeout' });
    expect(t.posts.map((p) => p.path)).toEqual(['/local/v1/vfs/mount', '/local/v1/vfs/mount/revoke']);
    expect(t.vfs.unmount).toHaveBeenCalled();
  });

  it('unmount stops the owned process, then revokes the capability', async () => {
    const t = setup();
    await t.drive.mount();
    const order: string[] = [];
    t.vfs.unmount.mockImplementationOnce(async () => void order.push('vfs'));
    t.agent.post.mockImplementationOnce(async (path: string) => {
      order.push(path);
      return { status: 200, body: enc.encode('{}') };
    });
    const status = await t.drive.unmount();
    expect(status.state).toBe('ready');
    expect(order).toEqual(['vfs', '/local/v1/vfs/mount/revoke']);
    expect(t.drive.mountedRoot()).toBeNull();
  });

  it('logout teardown leaves nothing mounted and reports signed-out', async () => {
    const t = setup();
    await t.drive.mount();
    t.setUser(null);
    const status = await t.drive.teardown();
    expect(status.state).toBe('signed-out');
    expect(t.vfs.unmount).toHaveBeenCalled();
    expect(t.posts.at(-1)?.path).toBe('/local/v1/vfs/mount/revoke');
  });

  it('a native self-unmount (authorization lost) stops showing a healthy mount', async () => {
    const t = setup();
    await t.drive.mount();
    t.emitVfs({ kind: 'unmounted', reason: 'authorization-lost' });
    await vi.waitFor(async () => expect((await t.drive.status()).state).toBe('failed'));
    expect((await t.drive.status()).error).toBe('authorization-lost');
    expect(t.posts.at(-1)?.path).toBe('/local/v1/vfs/mount/revoke');
  });

  it('sends a changed account list to the live mount (Batch 14), and nothing when not mounted', async () => {
    const t = setup();
    await t.drive.accountsChanged();
    expect(t.posts).toHaveLength(0);
    await t.drive.mount();
    t.mountAccounts.mockReturnValueOnce([]);
    await t.drive.accountsChanged();
    expect(t.posts.at(-1)).toEqual({ path: '/local/v1/vfs/mount/accounts', body: { generation: 1, accounts: [] } });
    expect((await t.drive.status()).state).toBe('mounted');
  });

  it('reports prerequisites, signed-out and no-accounts without mounting', async () => {
    const t = setup();
    t.setPrerequisite('winfsp-missing');
    expect(await t.drive.mount()).toMatchObject({ state: 'prerequisite-missing', prerequisite: 'winfsp-missing' });
    t.setPrerequisite(null);
    t.setUser(null);
    expect((await t.drive.mount()).state).toBe('signed-out');
    expect(t.mountAccounts).not.toHaveBeenCalled();
    const none = setup({ hasConnectedAccounts: async () => false });
    expect((await none.drive.status()).state).toBe('no-accounts');
  });

  it('admits no mounts after close and validates the drive letter', async () => {
    const t = setup();
    await t.drive.init();
    expect(await t.drive.setDriveLetter('C')).toEqual({ ok: false, error: 'invalid-drive-letter' });
    expect(await t.drive.setDriveLetter('Q')).toMatchObject({ ok: true, value: { driveLetter: 'Q' } });
    await t.drive.mount();
    expect((await t.drive.setDriveLetter('R')).ok).toBe(false);
    await t.drive.close();
    expect((await t.drive.mount()).state).not.toBe('mounted');
    expect(t.vfs.mount).toHaveBeenCalledTimes(1);
  });

  it('starts credential renewal for the mounted generation and stops it first on every teardown', async () => {
    const order: string[] = [];
    const pump = { start: vi.fn(async (g: number) => void order.push(`start:${g}`)), stop: vi.fn(() => void order.push('stop')) };
    const t = setup({ pump });
    t.vfs.unmount.mockImplementation(async () => void order.push('vfs-unmount'));
    await t.drive.mount();
    expect(pump.start).toHaveBeenCalledWith(1);
    await t.drive.teardown(); // logout / disconnect / agent restart
    expect(order).toEqual(['start:1', 'stop', 'vfs-unmount']);
    await t.drive.mount(); // a new mount is a new generation; the old one is never served again
    expect(pump.start).toHaveBeenLastCalledWith(2);
    await t.drive.unmount();
    expect(order.slice(-2)).toEqual(['stop', 'vfs-unmount']);
  });

  it('a failed mount never starts renewal', async () => {
    const pump = { start: vi.fn(async () => undefined), stop: vi.fn() };
    const t = setup({ pump });
    t.vfs.mount.mockRejectedValueOnce(new VfsMountError('startup-timeout'));
    expect((await t.drive.mount()).state).toBe('failed');
    expect(pump.start).not.toHaveBeenCalled();
  });

  it("reports the agent's real counters only while mounted", async () => {
    const readStatus = vi.fn(async (): Promise<unknown> => ({
      active: true,
      generation: 1,
      reads: { openHandles: 3, reads: 40, bytesReturned: 1000, providerBytes: 4_194_304, cacheBytes: 500, lastError: 'cancelled', renewals: { lastFailure: null } }
    }));
    const t = setup({ readStatus });
    expect((await t.drive.status()).activity).toBeNull();
    const mounted = await t.drive.mount();
    expect(mounted.activity).toEqual({ openFiles: 3, reads: 40, bytesReturned: 1000, providerBytes: 4_194_304, cacheBytes: 500, lastIssue: null });
    readStatus.mockRejectedValueOnce(new Error('agent gone'));
    expect((await t.drive.status()).activity).toBeNull(); // unknown, not invented
    await t.drive.unmount();
    expect((await t.drive.status()).activity).toBeNull();
  });

  it('maps agent read codes to safe user-level issues', () => {
    expect(readIssueFor('needs_reconnect')).toBe('reconnect-needed');
    expect(readIssueFor('content_permission_missing')).toBe('content-permission-missing');
    expect(readIssueFor('authorization_expired')).toBe('session-expired');
    expect(readIssueFor('file_changed')).toBe('file-changed');
    expect(readIssueFor('timeout')).toBe('timeout');
    expect(readIssueFor('stale_handle')).toBeNull();
    expect(readIssueFor('something-new')).toBe('other');
    expect(
      parseActivity({ reads: { reads: -5, bytesReturned: 1.5, renewals: { lastFailure: 'needs_reconnect' }, lastError: 'timeout' } })
    ).toEqual({ openFiles: 0, reads: 0, bytesReturned: 0, providerBytes: 0, cacheBytes: 0, lastIssue: 'reconnect-needed' });
    expect(parseActivity('nope')).toBeNull();
  });

  it('hands the cache key to the agent before mounting, so mounted Dropbox reads can be cached (Batch 10)', async () => {
    const order: string[] = [];
    const ensureCacheSession = vi.fn(async () => {
      order.push('cache-session');
      return true;
    });
    const t = setup({ ensureCacheSession });
    t.agent.post.mockImplementation(async (path: string) => {
      order.push(path);
      return path === '/local/v1/vfs/mount'
        ? { status: 201, body: new TextEncoder().encode(JSON.stringify({ generation: 1, capability: `hdv_${'C'.repeat(43)}` })) }
        : { status: 200, body: new TextEncoder().encode('{}') };
    });
    expect((await t.drive.mount()).state).toBe('mounted');
    expect(ensureCacheSession).toHaveBeenCalledTimes(1);
    expect(order.indexOf('cache-session')).toBeLessThan(order.indexOf('/local/v1/vfs/mount'));
  });

  it('pushes the saved streaming settings to the agent before mounting; a failure doesn\'t block the mount (Batch 10.5)', async () => {
    const order: string[] = [];
    const applyStreaming = vi.fn(async () => {
      order.push('streaming');
      return true;
    });
    const t = setup({ applyStreaming });
    t.agent.post.mockImplementation(async (path: string) => {
      order.push(path);
      return path === '/local/v1/vfs/mount'
        ? { status: 201, body: new TextEncoder().encode(JSON.stringify({ generation: 1, capability: `hdv_${'C'.repeat(43)}` })) }
        : { status: 200, body: new TextEncoder().encode('{}') };
    });
    expect((await t.drive.mount()).state).toBe('mounted');
    expect(order.indexOf('streaming')).toBeLessThan(order.indexOf('/local/v1/vfs/mount'));
    const failing = setup({ applyStreaming: vi.fn(async () => Promise.reject(new Error('agent busy'))) });
    expect((await failing.drive.mount()).state).toBe('mounted');
  });

  it('mounts uncached when the cache session is unavailable or fails', async () => {
    for (const ensureCacheSession of [vi.fn(async () => false), vi.fn(async () => Promise.reject(new Error('no key')))]) {
      const t = setup({ ensureCacheSession });
      expect((await t.drive.mount()).state).toBe('mounted');
      expect(ensureCacheSession).toHaveBeenCalledTimes(1);
    }
  });
});
