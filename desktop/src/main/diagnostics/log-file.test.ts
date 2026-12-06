import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiagnosticsSettings } from './diagnostics-settings';
import { LogFile, LOG_FILE_NAME } from './log-file';
import { redactLine } from './redact';

// Synthetic values shaped like real secrets (never real ones), assembled at run time so secret
// scanners don't report the test file itself.
const GOOGLE_ACCESS = ['ya29', 'SYNTHETICsyntheticSYNTHETIC0123456789'].join('.');
const GOOGLE_REFRESH = ['1/', '/0gSYNTHETIC-refresh-token-value-0123456789'].join('');
const DROPBOX_ACCESS = ['sl', 'BSYNTHETIC-dropbox-short-lived-token-0123456789'].join('.');
const CAPABILITY = 'hdv_' + 'A'.repeat(43);
const SECRET = 'S'.repeat(43);

describe('redactLine (Batch 17)', () => {
  it('removes tokens, OAuth parameters, handles and long opaque values', () => {
    const line = redactLine(
      `Authorization: Bearer ${GOOGLE_ACCESS} refresh=${GOOGLE_REFRESH} dbx ${DROPBOX_ACCESS} cap ${CAPABILITY} ` +
        `GET /callback?code=4/0AbCdEf&state=xyz123&code_verifier=vvv secret ${SECRET}`
    );
    for (const value of [GOOGLE_ACCESS, GOOGLE_REFRESH, DROPBOX_ACCESS, CAPABILITY, SECRET, '4/0AbCdEf', 'xyz123', 'vvv']) {
      expect(line).not.toContain(value);
    }
    expect(line).toContain('code=[redacted]');
    expect(line).toContain('state=[redacted]');
  });

  it('removes JSON token fields, emails, file paths and the Windows user name', () => {
    const line = redactLine(
      '{"refreshToken":"r-123","displayName":"Jane Doe","email":"jane.doe@example.com"} ' +
        'owner jane.doe@example.com opened H:\\Google Drive - Personal [jane]\\Taxes 2026.pdf (12 KiB)'
    );
    for (const value of ['r-123', 'Jane Doe', 'jane.doe@example.com', 'Taxes 2026.pdf', 'jane]', '12 KiB']) {
      expect(line).not.toContain(value); // a drive path goes up to the end of the line (names may have spaces)
    }
    expect(line).toContain('H:\\[path]');
    const cache = redactLine('cache folder C:\\Users\\JaneD\\AppData\\Local\\HyperDrive\\cache ok');
    expect(cache).toBe('cache folder C:\\Users\\[user]\\AppData\\Local\\HyperDrive\\cache ok');
  });

  it('keeps what support needs: times, levels, codes and numbers', () => {
    const line = '2026-12-06T10:48:12.889Z INFO [hyperdrive-agent] perf mounted-read bytes=65536 ms=812 status=file_changed';
    expect(redactLine(line)).toBe(line);
  });

  it('puts every line on one line and caps its length', () => {
    expect(redactLine('a\r\nb\nc')).toBe('a b c');
    expect(redactLine('x '.repeat(5_000)).length).toBeLessThanOrEqual(2_001);
  });
});

describe('LogFile (Batch 17)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hd-log-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const header = () => ['HyperDrive 0.1.0 (development build)', 'Windows 10.0.26300, x64'];

  it('writes a header and redacted lines; drops debug lines unless debug logging is on', async () => {
    const log = new LogFile({ dir, header, debug: false, now: () => new Date('2026-12-06T10:00:00Z') });
    log.write('INFO', 'app', 'HyperDrive started');
    log.write('DEBUG', 'app', 'hidden detail');
    log.write('INFO', 'agent', `token ${GOOGLE_ACCESS} for owner@example.com`);
    await log.flush();
    const text = await readFile(join(dir, LOG_FILE_NAME), 'utf8');
    expect(text).toContain('# HyperDrive log\n# HyperDrive 0.1.0 (development build)');
    expect(text).toContain('2026-12-06T10:00:00.000Z INFO  [app] HyperDrive started');
    expect(text).not.toContain('hidden detail');
    expect(text).not.toContain(GOOGLE_ACCESS);
    expect(text).not.toContain('owner@example.com');

    const verbose = new LogFile({ dir, header, debug: true });
    verbose.write('DEBUG', 'app', 'visible detail');
    await verbose.flush();
    expect(await readFile(join(dir, LOG_FILE_NAME), 'utf8')).toContain('visible detail');
  });

  it('rotates at the size limit and keeps at most `keep` old files, so the total stays bounded', async () => {
    const log = new LogFile({ dir, header, debug: false, maxBytes: 2_000, keep: 3 });
    for (let i = 0; i < 400; i++) log.write('INFO', 'app', `line ${i} ${'x'.repeat(40)}`);
    await log.flush();
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(['hyperdrive.1.log', 'hyperdrive.2.log', 'hyperdrive.3.log', 'hyperdrive.log']);
    let total = 0;
    for (const f of files) total += Buffer.byteLength(await readFile(join(dir, f), 'utf8'));
    expect(total).toBeLessThanOrEqual(4 * 2_000);
    // The newest line is in the current file, and every file starts with the header.
    expect(await readFile(join(dir, LOG_FILE_NAME), 'utf8')).toContain('line 399');
    for (const f of files) expect((await readFile(join(dir, f), 'utf8')).startsWith('# HyperDrive log')).toBe(true);
  });

  it('continues an existing file after a restart instead of starting over', async () => {
    const first = new LogFile({ dir, header, debug: false });
    first.write('INFO', 'app', 'before restart');
    await first.flush();
    const second = new LogFile({ dir, header, debug: false });
    second.write('INFO', 'app', 'after restart');
    await second.flush();
    const text = await readFile(join(dir, LOG_FILE_NAME), 'utf8');
    expect(text.indexOf('before restart')).toBeLessThan(text.indexOf('after restart'));
    expect(text.match(/# HyperDrive log/g)).toHaveLength(1);
  });

  it('copies oldest first under a fresh header, redacting again (lines written by older versions too)', async () => {
    const log = new LogFile({ dir, header, debug: false, maxBytes: 600, keep: 2, now: () => new Date('2026-12-06T11:00:00Z') });
    for (let i = 0; i < 20; i++) log.write('INFO', 'app', `event ${i}`);
    await log.flush();
    // A line that reached the file without redaction (for example from an older build) is redacted on copy.
    const { appendFile } = await import('node:fs/promises');
    await appendFile(join(dir, LOG_FILE_NAME), `2026-12-06T10:59:59.000Z INFO  [app] leaked ${DROPBOX_ACCESS}\n`);

    const copy = await log.supportCopy();
    expect(copy.text.startsWith('# HyperDrive support log (redacted), copied 2026-12-06T11:00:00.000Z')).toBe(true);
    expect(copy.text).not.toContain(DROPBOX_ACCESS);
    const events = [...copy.text.matchAll(/event (\d+)/g)].map((m) => Number(m[1]));
    expect(events).toEqual([...events].sort((a, b) => a - b)); // oldest first
    expect(events.at(-1)).toBe(19);
    expect(copy.lines).toBeGreaterThan(0);
  });

  it('never throws when the folder can’t be written, and reports it', async () => {
    const failing = {
      mkdir: async () => {
        throw new Error('EACCES');
      }
    } as never;
    const log = new LogFile({ dir, header, debug: false, fs: failing });
    log.write('INFO', 'app', 'lost');
    await log.flush();
    expect(log.unavailable).toBe(true);
    await expect(new LogFile({ dir: join(dir, 'empty'), header, debug: false }).supportCopy()).rejects.toThrow();
  });
});

describe('DiagnosticsSettings (Batch 17)', () => {
  it('is off unless the file says exactly v1 + true, and saves atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-diag-'));
    try {
      const file = join(dir, 'diagnostics.json');
      const settings = new DiagnosticsSettings(file);
      expect(settings.loadSync()).toBe(false); // no file
      await settings.save(true);
      expect(settings.loadSync()).toBe(true);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 1, debugLogging: true });
      expect(new DiagnosticsSettings(file, () => '{"v":1,"debugLogging":"yes"}').loadSync()).toBe(false);
      expect(new DiagnosticsSettings(file, () => 'garbage').loadSync()).toBe(false);
      await expect(settings.save('on' as never)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
