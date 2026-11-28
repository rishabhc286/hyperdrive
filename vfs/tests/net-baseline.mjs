// SPDX-License-Identifier: GPL-3.0-only
// Network baseline for docs/performance.md (Batch 10.5), independent of HyperDrive: raw download
// bandwidth and parallel scaling (Cloudflare's public speed-test endpoint) and connection/TLS/first-
// byte timings to the provider API hosts (unauthenticated requests; they answer 4xx). Sends no
// account data. Uses curl (bundled with Windows) for per-phase timings.
import { execFile } from 'node:child_process';

const curl = (args) => new Promise((r) => execFile('curl', args, { windowsHide: true, timeout: 120_000 }, (e, out) => r(out.trim())));
const fmt = '%{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total} %{size_download} %{http_version} %{num_connects}';
const parse = (line) => {
  const [dns, tcp, tls, ttfb, total, bytes, http, connects] = line.split(' ');
  return { dns: +dns, tcp: +tcp, tls: +tls, ttfb: +ttfb, total: +total, bytes: +bytes, http, connects: +connects };
};
const ms = (s) => `${Math.round(s * 1000)} ms`;

console.log('== Provider API hosts: fresh connection per request (unauthenticated) ==');
for (const [name, url, method] of [['googleapis (Drive media host)', 'https://www.googleapis.com/drive/v3/files/x?alt=media', 'GET'], ['content.dropboxapi.com', 'https://content.dropboxapi.com/2/files/download', 'POST']]) {
  for (let i = 0; i < 3; i++) {
    const t = parse(await curl(['-s', '-o', 'NUL', '-X', method, '-w', fmt, url]));
    console.log(`${name} #${i + 1}: dns ${ms(t.dns)} | tcp ${ms(t.tcp - t.dns)} | tls ${ms(t.tls - t.tcp)} | server ${ms(t.ttfb - t.tls)} | total ${ms(t.total)} | HTTP/${t.http}`);
  }
  // Reuse: 5 requests on one connection (curl reuses when given several URLs).
  const urls = Array.from({ length: 5 }, () => url);
  const out = await curl(['-s', '-X', method, ...urls.flatMap((u) => ['-o', 'NUL', '-w', `${fmt}\\n`, u])]);
  const ts = out.split(/\r?\n/).filter(Boolean).map(parse);
  console.log(`${name} 5 requests on one connection: totals ${ts.map((t) => ms(t.total)).join(', ')}; new connections ${ts.reduce((a, t) => a + t.connects, 0)}`);
}

console.log('== Download bandwidth (speed.cloudflare.com, 25 MB) ==');
const big = parse(await curl(['-s', '-o', 'NUL', '-w', fmt, 'https://speed.cloudflare.com/__down?bytes=25000000']));
console.log(`1 connection: ${(big.bytes / 1048576 / (big.total - big.ttfb)).toFixed(2)} MiB/s transfer (first byte ${ms(big.ttfb)})`);
for (const n of [1, 2, 4, 8]) {
  const each = Math.floor(32_000_000 / n);
  const t0 = Date.now();
  const outs = await Promise.all(Array.from({ length: n }, () => curl(['-s', '-o', 'NUL', '-w', fmt, `https://speed.cloudflare.com/__down?bytes=${each}`])));
  const secs = (Date.now() - t0) / 1000;
  const bytes = outs.map(parse).reduce((a, t) => a + t.bytes, 0);
  console.log(`${n} parallel: ${(bytes / 1048576 / secs).toFixed(2)} MiB/s aggregate (${(bytes / 1048576).toFixed(1)} MiB in ${secs.toFixed(1)} s)`);
}
