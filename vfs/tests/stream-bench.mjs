// SPDX-License-Identifier: GPL-3.0-only
// Streaming benchmark (Batch 10.5) through the MOUNTED drive, per provider. Non-cached reads via
// unbuffered-bench.ps1 so each read reaches the drive with an exact size. Combines what the
// application sees with the agent's own DEBUG timing lines (desktop console log) and the agent's
// TCP connections, to separate provider time from HyperDrive overhead. Records timings and sizes only.
//
//   node vfs/tests/stream-bench.mjs <label> <drive letter> <parent folder> <desktop console log> [provider filter]
// Uses HD-Stream/hd-64mib.bin (single-request tests) and HD-Stream/bbb-index-at-end.m4v (parallel test).
// Run each label against a cold Dropbox cache (clear it in Settings) for comparable numbers.
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [label = 'run', letter = 'H', parent = 'HyperDrive-test-files', logPath, only] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const MiB = 1024 * 1024;
const run = (cmd, args, timeout = 600_000) => new Promise((r) => execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 16 * MiB }, (e, out) => r(out.trim())));
const bench = async (path, offset, length, count, mode = 'seq', span = 0) => {
  const out = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'unbuffered-bench.ps1'), '-Path', path, '-Offset', String(offset), '-Length', String(length), '-Count', String(count), '-Mode', mode, '-Span', String(span)]);
  try { return JSON.parse(out.split(/\r?\n/).pop()); } catch { return { ok: false, error: out.slice(0, 200) }; }
};
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const logSize = () => (logPath ? statSync(logPath).size : 0);
/** Windows PowerShell's `*>` redirection wraps long lines at the console width: rejoin them. */
export function joinWrapped(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (out.length && line && !line.startsWith('[') && !line.startsWith(' ') && out[out.length - 1].includes(' perf ')) out[out.length - 1] += line;
    else out.push(line);
  }
  return out;
}
const perfSince = (from) => {
  if (!logPath) return [];
  const text = readFileSync(logPath).subarray(from).toString('utf8');
  return joinWrapped(text).filter((l) => l.includes(' perf ')).map((l) => {
    const kv = Object.fromEntries([...l.matchAll(/(\w+)=([^\s]+)/g)].map((m) => [m[1], m[2]]));
    return { kind: l.includes('provider-request') ? 'provider' : 'mounted', ...kv };
  });
};
const agentPid = async () => Number((await run('powershell', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'java.exe' -and $_.CommandLine -like '*hyperdrive-agent*' } | Select-Object -First 1).ProcessId"])) || null);
const tcp443 = async (pid) => Number(await run('powershell', ['-NoProfile', '-Command', `@(Get-NetTCPConnection -OwningProcess ${pid} -RemotePort 443 -State Established -ErrorAction SilentlyContinue).Count`])) || 0;

const pid = await agentPid();
const accounts = readdirSync(`${letter}:\\`).filter((n) => !only || n.startsWith(only));
console.log(`== stream-bench "${label}" ${new Date().toISOString()} agent pid ${pid ?? 'n/a'}`);
for (const account of accounts.sort()) {
  const provider = account.startsWith('Google') ? 'Google Drive' : 'Dropbox';
  const base = `${letter}:\\${account}\\${parent}\\HD-Stream`;
  const bin = `${base}\\hd-64mib.bin`;
  const vid = `${base}\\bbb-index-at-end.m4v`;
  const rows = [];
  const step = async (name, fn, appBytes) => {
    const from = logSize();
    const t0 = Date.now();
    const r = await fn();
    const wall = Date.now() - t0;
    await new Promise((res) => setTimeout(res, 300)); // let console lines land
    const perf = perfSince(from);
    const prov = perf.filter((p) => p.kind === 'provider');
    const mounted = perf.filter((p) => p.kind === 'mounted');
    rows.push({ name, wall, r, prov, mounted, appBytes });
    return { r, wall, prov, mounted };
  };
  const tcpBefore = pid ? await tcp443(pid) : 0;
  await step('first byte: open + 64 KiB at offset 0', () => bench(bin, 0, 65536, 1), 65536);
  await step('8 scattered 4 KiB reads', () => bench(bin, 8 * MiB, 4096, 8, 'scatter', 48 * MiB), 8 * 4096);
  await step('8 MiB sequential as 128 x 64 KiB', () => bench(bin, 56 * MiB, 65536, 128), 8 * MiB);
  await step('8 MiB sequential as 2 x 4 MiB', () => bench(bin, 4 * MiB, 4 * MiB, 2), 8 * MiB);
  for (const n of [1, 2, 4, 8]) {
    const region = { 1: 8, 2: 16, 4: 32, 8: 64 }[n] * MiB;
    await step(`${n} parallel 4 MiB reads`, () => Promise.all(Array.from({ length: n }, (_, i) => bench(vid, region + i * 4 * MiB, 4 * MiB, 1))), n * 4 * MiB);
  }
  const tcpAfter = pid ? await tcp443(pid) : 0;
  console.log(`\n--- ${provider} (${label}) ---`);
  for (const { name, wall, r, prov, mounted, appBytes } of rows) {
    const results = Array.isArray(r) ? r : [r];
    const reads = results.flatMap((x) => x.reads ?? []);
    const errors = results.filter((x) => !x.ok).length + reads.filter((x) => x.error).length;
    const readMs = reads.map((x) => x.ms);
    const provBytes = sum(prov.map((p) => Number(p.bytes)));
    const hdrs = prov.map((p) => Number(p.headersMs));
    const bodies = prov.map((p) => Number(p.bodyMs));
    const mountedMs = mounted.map((m) => Number(m.totalMs));
    const overhead = readMs.length && mountedMs.length ? median(readMs) - median(mountedMs) : NaN;
    console.log(`${name}: wall ${wall} ms; app reads ${reads.length} (median ${median(readMs).toFixed(0)} ms${results[0]?.openMs ? `, open ${results[0].openMs.toFixed(0)} ms` : ''}); ` +
      `throughput ${(appBytes / MiB / (wall / 1000)).toFixed(2)} MiB/s; provider requests ${prov.length} (headers median ${median(hdrs)} ms, body median ${median(bodies)} ms, ${(provBytes / MiB).toFixed(2)} MiB, http ${[...new Set(prov.map((p) => p.http))].join('/') || '-'}); ` +
      `amplification ${(provBytes / appBytes).toFixed(2)}x; drive+loopback overhead ~${Number.isNaN(overhead) ? '?' : overhead.toFixed(0)} ms/read; errors ${errors}`);
  }
  const totalReq = sum(rows.map((x) => x.prov.length));
  console.log(`connections: agent had ${tcpBefore} established :443 connection(s) before, ${tcpAfter} after, for ${totalReq} provider requests`);
}
