// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_INTERVAL_MS, FIRST_CHECK_MS, UpdateChecker } from './update-checker';
import { UpdateSettings } from './update-settings';
import { compareVersions, DOWNLOAD_PAGE_URL, parseVersionFile, RELEASES_URL, trustedReleaseUrl, VERSION_FILE_URL } from './version-file';

const FILE = {
  schema: 1,
  latest: '0.2.0',
  minimumSupported: '0.1.0',
  downloadPage: `${RELEASES_URL}/latest`,
  releaseNotes: `${RELEASES_URL}/tag/v0.2.0`,
  publishedAt: '2027-01-15'
};
const SERVED_FROM = 'https://release-assets.githubusercontent.com/some/file';

function answer(body: unknown, { status = 200, url = SERVED_FROM }: { status?: number; url?: string } = {}): Response {
  const response = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function checker(options: { version?: string; enabled?: boolean; automatic?: boolean; fetch?: () => Promise<Response> } = {}) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(options.fetch ?? (() => Promise.resolve(answer(FILE))));
  const save = vi.fn(async () => undefined);
  const log = vi.fn();
  const onChange = vi.fn();
  const updates = new UpdateChecker({
    currentVersion: options.version ?? '0.1.1',
    settings: { loadSync: () => options.enabled ?? true, save },
    fetch,
    automatic: options.automatic ?? true,
    onChange,
    log
  });
  return { updates, fetch, save, log, onChange };
}

describe('version file', () => {
  it('compares versions as numbers', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.9', '0.2.0')).toBeLessThan(0);
  });

  it.each([
    ['not JSON', 'nope'],
    ['null', 'null'],
    ['another schema', { ...FILE, schema: 2 }],
    ['a pre-release version', { ...FILE, latest: '0.2.0-beta' }],
    ['a version with markup', { ...FILE, latest: '<b>1</b>' }],
    ['a number as version', { ...FILE, latest: 1 }],
    ['no minimum', { ...FILE, minimumSupported: undefined }],
    ['a minimum above the latest', { ...FILE, minimumSupported: '0.3.0' }]
  ])('refuses %s', (_name, body) => {
    expect(parseVersionFile(typeof body === 'string' ? body : JSON.stringify(body))).toBeNull();
  });

  it.each([
    'https://evil.example/rishabhc286/hyperdrive/releases/latest',
    'https://github.com.evil.example/rishabhc286/hyperdrive/releases/latest',
    'https://github.com/rishabhc286/hyperdrive/releases/../../../someone/else/releases',
    'https://github.com/rishabhc286/hyperdrive/releases/%2e%2e/%2e%2e/other',
    'https://github.com/rishabhc286/hyperdrive/releases-fake',
    'https://github.com/rishabhc286/hyperdrive-fake/releases/latest',
    'https://user@github.com/rishabhc286/hyperdrive/releases/latest',
    'http://github.com/rishabhc286/hyperdrive/releases/latest',
    'file:///C:/Windows/System32/calc.exe',
    42
  ])('drops the link %s', (link) => {
    expect(trustedReleaseUrl(link)).toBeNull();
    const file = parseVersionFile(JSON.stringify({ ...FILE, downloadPage: link, releaseNotes: link }));
    expect(file).toMatchObject({ downloadPage: DOWNLOAD_PAGE_URL, releaseNotes: null });
  });
});

describe('UpdateChecker', () => {
  it.each([
    ['0.1.1', 'available'],
    ['0.2.0', 'up-to-date'],
    ['0.3.0', 'up-to-date'],
    ['0.0.9', 'unsupported']
  ])('version %s is %s', async (version, state) => {
    const { updates } = checker({ version });
    expect(updates.status().state).toBe('unknown');
    expect(await updates.check()).toMatchObject({ state, latestVersion: '0.2.0', checking: false, lastCheckFailed: false });
  });

  it('asks only for the version file, with nothing that identifies the user', async () => {
    const { updates, fetch } = checker();
    await updates.check();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(VERSION_FILE_URL);
    expect(init).toMatchObject({ credentials: 'omit', headers: { Accept: 'application/json', 'User-Agent': 'HyperDrive/0.1.1' } });
    expect(Object.keys(init.headers as object)).toHaveLength(2);
    expect(init.body).toBeUndefined();
  });

  it.each([
    ['offline', () => Promise.reject(new Error('fetch failed'))],
    ['no release yet', () => Promise.resolve(answer('Not Found', { status: 404 }))],
    ['a bad file', () => Promise.resolve(answer('{'))],
    ['an endless file', () => Promise.resolve(answer('x'.repeat(17 * 1024)))],
    ['a redirect away from GitHub', () => Promise.resolve(answer(FILE, { url: 'https://githubusercontent.com.evil.example/x' }))]
  ])('%s: keeps working and says the check failed', async (_name, fetch) => {
    const { updates, log } = checker({ fetch });
    expect(await updates.check()).toMatchObject({ state: 'unknown', latestVersion: null, lastCheckFailed: true, checking: false });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good answer when a later check fails', async () => {
    const { updates, fetch } = checker();
    await updates.check();
    fetch.mockRejectedValueOnce(new Error('offline'));
    expect(await updates.check()).toMatchObject({ state: 'available', lastCheckFailed: true });
  });

  it('shares one request between calls and reports that it is checking', async () => {
    const { updates, fetch, onChange } = checker();
    const [a, b] = await Promise.all([updates.check(), updates.check()]);
    expect(a).toEqual(b);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls.map(([s]) => (s as { checking: boolean }).checking)).toEqual([true, false]);
  });

  describe('automatic checks', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('run 30 seconds after the start, then daily, until stopped', async () => {
      const { updates, fetch } = checker();
      updates.start();
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      expect(fetch).toHaveBeenCalledTimes(2);
      updates.stop();
      await vi.advanceTimersByTimeAsync(2 * CHECK_INTERVAL_MS);
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['turned off', { enabled: false }],
      ['a development build', { automatic: false }]
    ])('never run when %s, but "Check now" works', async (_name, options) => {
      const { updates, fetch } = checker(options);
      updates.start();
      await vi.advanceTimersByTimeAsync(3 * CHECK_INTERVAL_MS);
      expect(fetch).not.toHaveBeenCalled();
      await updates.check();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('stop when turned off and start again when turned on', async () => {
      const { updates, fetch, save } = checker();
      updates.start();
      expect(await updates.setEnabled(false)).toMatchObject({ enabled: false });
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
      expect(fetch).not.toHaveBeenCalled();
      await updates.setEnabled(true);
      await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(save.mock.calls).toEqual([[false], [true]]);
    });
  });
});

describe('UpdateSettings', () => {
  it('is on unless the file says off', () => {
    const load = (text: string) => new UpdateSettings('f', () => text).loadSync();
    expect(load('{"v":1,"enabled":false}')).toBe(false);
    expect(load('{"v":1,"enabled":true}')).toBe(true);
    expect(load('null')).toBe(true);
    expect(load('broken')).toBe(true);
  });
});
