// SPDX-License-Identifier: GPL-3.0-only
// LIVE check (Batch 10): reads the user's non-sensitive test files through the MOUNTED HyperDrive
// drive (real desktop app, real backend, real Google Drive / Dropbox) and compares them with the
// local originals. Records only sizes, hashes, timings and cache-file counts; never contents.
//
//   node vfs/tests/live-drive-check.mjs <drive letter> <local HD-Test folder> <agent data dir> [parent folder]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { copyFile, open, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const letter = (process.argv[2] ?? 'H').replace(':', '').toUpperCase();
const local = process.argv[3] ?? join(process.env.USERPROFILE, 'HyperDrive-test-files', 'HD-Test');
const agentData = process.argv[4] ?? join(process.env.APPDATA, 'HyperDrive', 'agent');
// Optional folder (relative to each account root) that contains HD-Test, e.g. HyperDrive-test-files.
const parent = process.argv[5] ? `${process.argv[5].replace(/[\\/]+$/, '')}\\` : '';
const results = [];
const info = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const run = (cmd, args, timeout = 120_000) => new Promise((r) => {
  const t0 = Date.now();
  execFile(cmd, args, { windowsHide: true, timeout }, (error, stdout, stderr) => r({ code: error ? (error.code ?? 'error') : 0, stdout, stderr, ms: Date.now() - t0 }));
});
const ps = (script, timeout) => run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], timeout);
const appPath = async (exe) => {
  const r = await ps(`(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}' -ErrorAction SilentlyContinue).'(default)'`);
  const p = r.stdout.trim().replace(/^"|"$/g, '');
  return p && existsSync(p) ? p : null;
};
const hdcFiles = () => {
  const out = [];
  const walk = (d) => { if (!existsSync(d)) return; for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : n.endsWith('.hdc') && out.push(p); } };
  walk(join(agentData, 'cache'));
  return out;
};

const root = `${letter}:\\`;
const top = (await readdir(root)).sort();
console.log(`INFO drive ${letter}: shows ${top.length} account folder(s)`);
const google = top.find((n) => /^Google Drive - (Personal|Team space) \[[0-9a-f]{8}\]$/.test(n));
const dropbox = top.find((n) => /^Dropbox - (Personal|Team space) \[[0-9a-f]{8}\]$/.test(n));
check('live: both connected accounts appear, without emails or names', !!google && !!dropbox && !top.some((n) => n.includes('@')), top.join(' | '));
const accounts = [['Google Drive', google], ['Dropbox', dropbox]].filter(([, d]) => d);
const files = readdirSync(local).filter((n) => statSync(join(local, n)).isFile()).sort();

for (const [provider, dir] of accounts) {
  const base = `${root}${dir}\\${parent}HD-Test`;
  if (!existsSync(base)) {
    check(`${provider}: HD-Test folder visible`, false, 'not found at the account root');
    continue;
  }
  const listing = (await readdir(base)).sort();
  check(`${provider}: HD-Test lists the uploaded files`, files.every((f) => listing.includes(f)), `${listing.length} entries`);
  const extra = listing.filter((n) => !files.includes(n) && n !== 'nested' && n !== 'many-files');
  if (extra.length) info.push(`${provider} extra names as shown by the drive: ${JSON.stringify(extra)}`);
  if (existsSync(`${base}\\many-files`)) {
    const n = (await readdir(`${base}\\many-files`)).length;
    check(`${provider}: 250-file folder lists completely (pagination)`, n === 250, `${n} entries`);
  }
  if (existsSync(`${base}\\nested\\hd-nested.bin`)) {
    check(`${provider}: nested folder file matches SHA-256`, sha(await readFile(`${base}\\nested\\hd-nested.bin`)) === sha(readFileSync(join(local, 'nested', 'hd-nested.bin'))));
  }
  const hdcBefore = hdcFiles().length;
  // Full reads and copies, SHA-256 against the originals.
  for (const f of files) {
    const want = readFileSync(join(local, f));
    const st = await stat(`${base}\\${f}`).catch(() => null);
    if (!st) {
      check(`${provider}: ${f} present`, false);
      continue;
    }
    const t0 = Date.now();
    const got = await readFile(`${base}\\${f}`).catch((e) => e);
    const ms = Date.now() - t0;
    const ok = Buffer.isBuffer(got) && got.length === want.length && sha(got) === sha(want);
    check(`${provider}: full read of ${f} (${want.length} B) matches SHA-256`, ok, Buffer.isBuffer(got) ? `${ms} ms` : `error ${got.code}`);
    if (want.length >= 1024 * 1024 && ok) info.push(`${provider} ${f}: ${(want.length / 1048576 / (ms / 1000)).toFixed(2)} MiB/s first read (includes open)`);
  }
  const copyDir = mkdtempSync(join(tmpdir(), 'hd-live-copy-'));
  await copyFile(`${base}\\hd-5mib.bin`, join(copyDir, 'c.bin'));
  check(`${provider}: CopyFile of hd-5mib.bin out of the drive matches SHA-256`, sha(readFileSync(join(copyDir, 'c.bin'))) === sha(readFileSync(join(local, 'hd-5mib.bin'))));
  rmSync(copyDir, { recursive: true, force: true });
  // Bounded reads at offsets (the Verify-read matrix, through the drive).
  const small = readFileSync(join(local, 'hd-small.bin'));
  const h = await open(`${base}\\hd-small.bin`, 'r');
  const at = async (fh, off, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, off); return b.subarray(0, bytesRead); };
  check(`${provider}: hd-small.bin offset 0, 100 bytes`, (await at(h, 0, 100)).equals(small.subarray(0, 100)));
  check(`${provider}: hd-small.bin offset 100, 500 bytes`, (await at(h, 100, 500)).equals(small.subarray(100, 600)));
  check(`${provider}: hd-small.bin final partial (offset 900, asks 500, gets 100)`, (await at(h, 900, 500)).equals(small.subarray(900)));
  check(`${provider}: hd-small.bin at EOF returns 0 bytes`, (await at(h, 1000, 100)).length === 0);
  await h.close();
  const big = readFileSync(join(local, 'hd-5mib.bin'));
  const h2 = await open(`${base}\\hd-5mib.bin`, 'r');
  const t1 = Date.now();
  check(`${provider}: hd-5mib.bin across the 4 MiB chunk boundary`, (await at(h2, 4194000, 1000)).equals(big.subarray(4194000, 4195000)), `${Date.now() - t1} ms`);
  await h2.close();
  if (existsSync(`${base}\\hd-empty.bin`)) {
    check(`${provider}: zero-byte file reads as empty`, (await readFile(`${base}\\hd-empty.bin`)).length === 0);
  } else {
    info.push(`${provider}: hd-empty.bin not present in the cloud copy (not uploaded?) - zero-byte check not executed here`);
  }
  const hdcAfter = hdcFiles().length;
  info.push(`${provider}: encrypted cache chunk files before ${hdcBefore}, after ${hdcAfter}`);
  if (provider === 'Google Drive') check('Google: no persistent cache files written for Google reads', hdcAfter === hdcBefore, `${hdcBefore} -> ${hdcAfter}`);
  if (provider === 'Dropbox') {
    info.push(hdcAfter > hdcBefore
      ? 'DROPBOX CACHE DECISION: chunks were admitted, i.e. Dropbox-API-Result proved the requested rev on ranged downloads'
      : 'DROPBOX CACHE DECISION: no chunk admitted (revision not proven on ranged downloads, or cache disabled/key unavailable): reads served uncached');
  }
}

// No plaintext in the cache: no .hdc contains a 4 KiB run of the original hd-5mib.bin bytes.
const needle = readFileSync(join(local, 'hd-5mib.bin')).subarray(12288, 16384);
const hdc = hdcFiles();
check('no plaintext test content in any encrypted cache file', !hdc.some((p) => readFileSync(p).includes(needle)), `${hdc.length} files scanned`);

// Applications on the live drive (headless where possible).
for (const [provider, dir] of accounts) {
  const base = `${root}${dir}\\${parent}HD-Test`;
  if (!existsSync(base)) continue;
  const img = await ps(`Add-Type -AssemblyName PresentationCore; $s=[IO.File]::OpenRead('${base}\\hd-test.png'); try { $d=[Windows.Media.Imaging.BitmapDecoder]::Create($s,'None','OnLoad'); "$($d.Frames[0].PixelWidth)x$($d.Frames[0].PixelHeight)" } finally { $s.Dispose() }`);
  check(`${provider}: Windows Imaging Component decodes hd-test.png`, img.stdout.trim() === '2400x1600', img.stdout.trim());
  const zip = await ps(`(New-Object -ComObject Shell.Application).NameSpace('${base}\\hd-test.zip').Items() | ForEach-Object { $_.Name }`);
  check(`${provider}: Explorer zip folder lists hd-test.zip`, zip.stdout.trim().split(/\r?\n/).filter(Boolean).length === 2, zip.stdout.trim().replace(/\r?\n/g, '|'));
  const edge = await appPath('msedge.exe');
  if (edge) {
    const work = mkdtempSync(join(tmpdir(), 'hd-live-edge-'));
    const r = await run(edge, ['--headless', '--disable-gpu', `--user-data-dir=${join(work, 'p')}`, `--print-to-pdf=${join(work, 'o.pdf')}`, `file:///${base.replace(/\\/g, '/')}/hd-test.pdf`]);
    const size = existsSync(join(work, 'o.pdf')) ? statSync(join(work, 'o.pdf')).size : 0;
    check(`${provider}: Edge (headless) opens and prints hd-test.pdf`, size > 10_000, `${size} B, ${r.ms} ms`);
    rmSync(work, { recursive: true, force: true });
  }
  const vlc = await appPath('vlc.exe');
  if (vlc) {
    for (const [f, start] of [['hd-test.mp4', 0], ['hd-test.mp4', 30], ['hd-test.mp4', 5], ['hd-test.wav', 25]]) {
      const r = await run(vlc, ['-I', 'dummy', '--aout=dummy', '--vout=dummy', '--play-and-exit', `--start-time=${start}`, '--run-time=3', `${base}\\${f}`, 'vlc://quit'], 90_000);
      // Batch 11: VLC's "PCR is called too late (pts_delay increased ...)" is a late-data timing warning
      // printed with the "main input error" prefix while playback continues; it is not a read failure.
      // Every other main input error, open/access error or a non-zero exit still fails the check.
      const errors = r.stderr.split(/\r?\n/).filter((l) => /main input error|cannot open|access error/i.test(l)
        && !/PCR\s+is called too late/i.test(l));
      check(`${provider}: VLC (headless) plays ${f} from ${start} s`, r.code === 0 && errors.length === 0, `${r.ms} ms`);
    }
  }
}
// Read-only enforcement on the live drive.
if (dropbox) {
  const base = `${root}${dropbox}\\${parent}HD-Test`;
  const rejects = async (fn) => { try { await fn(); return false; } catch { return true; } };
  const { writeFile, unlink, mkdir } = await import('node:fs/promises');
  check('live drive: creating a file is rejected', await rejects(() => writeFile(`${base}\\new.txt`, 'x')));
  check('live drive: deleting a file is rejected', await rejects(() => unlink(`${base}\\hd-small.bin`)));
  check('live drive: creating a folder is rejected', await rejects(() => mkdir(`${base}\\newdir`)));
}
for (const line of info) console.log(`INFO ${line}`);
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length} checks, ${failed} failed -- LIVE Google Drive / Dropbox through drive ${letter}:`);
process.exit(failed === 0 ? 0 : 1);
