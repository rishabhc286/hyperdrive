// SPDX-License-Identifier: GPL-3.0-only
// Summarizes the agent's DEBUG "perf" lines (Batch 10.5) from the desktop console log for a time
// window: per provider, request count, size classes, time to response headers (connect + TLS +
// provider processing) and body transfer time, plus mounted-read totals. Timings and sizes only.
//
//   node vfs/tests/perf-log-summary.mjs <desktop console log> <from ISO time> [to ISO time]
import { readFileSync } from 'node:fs';

const [logPath, fromIso, toIso] = process.argv.slice(2);
const from = Date.parse(fromIso);
const to = toIso ? Date.parse(toIso) : Infinity;
const lines = [];
for (const line of readFileSync(logPath, 'utf8').split(/\r?\n/)) {
  if (lines.length && line && !line.startsWith('[') && !line.startsWith(' ') && lines[lines.length - 1].includes(' perf ')) lines[lines.length - 1] += line;
  else lines.push(line);
}
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
const recs = lines.filter((l) => l.includes(' perf ')).map((l) => {
  const ts = Date.parse((/\] (\S+Z) DEBUG/.exec(l) ?? [])[1]);
  const kv = Object.fromEntries([...l.matchAll(/(\w+)=([^\s]+)/g)].map((m) => [m[1], m[2]]));
  return { ts, kind: l.includes('provider-request') ? 'provider' : 'mounted', ...kv };
}).filter((r) => r.ts >= from && r.ts <= to);
for (const provider of ['DROPBOX', 'GOOGLE_DRIVE']) {
  const prov = recs.filter((r) => r.kind === 'provider' && r.provider === provider);
  const mounted = recs.filter((r) => r.kind === 'mounted' && r.provider === provider);
  if (!prov.length && !mounted.length) continue;
  console.log(`\n${provider}: ${prov.length} provider requests, ${mounted.length} mounted reads`);
  const classes = new Map();
  for (const p of prov) {
    const b = Number(p.bytes);
    const k = b >= 4 * 1048576 ? '4 MiB' : b >= 1048576 ? '1-4 MiB' : b >= 65536 ? '64 KiB-1 MiB' : '< 64 KiB';
    if (!classes.has(k)) classes.set(k, []);
    classes.get(k).push(p);
  }
  for (const [k, ps] of classes) {
    const h = ps.map((p) => Number(p.headersMs));
    const bodies = ps.map((p) => Number(p.bodyMs));
    const mibs = ps.filter((p) => Number(p.bodyMs) > 0).map((p) => Number(p.bytes) / 1048576 / (Number(p.bodyMs) / 1000));
    console.log(`  ${k}: ${ps.length} requests; headers median ${median(h)} ms (p90 ${pct(h, 0.9)}); body median ${median(bodies)} ms; body rate median ${median(mibs).toFixed(2)} MiB/s; http ${[...new Set(ps.map((p) => p.http))].join('/')}`);
  }
  const totals = mounted.map((m) => Number(m.totalMs));
  const reqBytes = mounted.reduce((a, m) => a + Number(m.requested), 0);
  const provBytes = mounted.reduce((a, m) => a + Number(m.providerBytes), 0);
  const cacheBytes = mounted.reduce((a, m) => a + Number(m.cacheBytes), 0);
  console.log(`  mounted reads: total median ${median(totals)} ms (p90 ${pct(totals, 0.9)}); requested ${(reqBytes / 1048576).toFixed(2)} MiB, provider ${(provBytes / 1048576).toFixed(2)} MiB, persistent cache ${(cacheBytes / 1048576).toFixed(2)} MiB`);
}
