// SPDX-License-Identifier: GPL-3.0-only
// Dependency vulnerability check (Batch 11, CI policy Batch 12): queries the public OSV.dev API
// (https://api.osv.dev, /v1/querybatch, then /v1/vulns/{id} for severity) for each Maven coordinate in
// `mvn dependency:list` output files. Sends only public package coordinates (group:artifact and
// version); no project or user data.
//
// Severity per advisory: the GitHub-reviewed level (database_specific.severity: LOW / MODERATE / HIGH /
// CRITICAL) when present; otherwise UNKNOWN. Policy: exit 1 when any advisory is at or above
// --fail-on (default HIGH; UNKNOWN counts as HIGH so nothing slips through unrated); lower ones
// are reported as warnings.
//
//   node tools/osv-check.mjs [--fail-on=CRITICAL|HIGH|MODERATE|LOW] <dependency-list.txt>...
import { readFileSync } from 'node:fs';

const RANK = { LOW: 1, MODERATE: 2, MEDIUM: 2, HIGH: 3, CRITICAL: 4, UNKNOWN: 3 };
const args = process.argv.slice(2);
const failOn = (args.find((a) => a.startsWith('--fail-on='))?.split('=')[1] ?? 'HIGH').toUpperCase();
if (!RANK[failOn]) throw new Error(`unknown --fail-on level ${failOn}`);
const coords = new Map();
for (const file of args.filter((a) => !a.startsWith('--'))) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    // e.g. "   tools.jackson.core:jackson-databind:jar:3.0.1:compile -- module ..."
    const m = /^\s*([\w.-]+):([\w.-]+):(?:jar|pom|war)(?::[\w.-]+)?:([\w.+-]+):(compile|runtime)/.exec(line);
    if (m) coords.set(`${m[1]}:${m[2]}@${m[3]}`, { name: `${m[1]}:${m[2]}`, version: m[3] });
  }
}
const list = [...coords.values()];
const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`OSV answered ${res.status}`);
  return res.json();
};
const severityCache = new Map();
async function severity(id) {
  if (!severityCache.has(id)) {
    const res = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`);
    const v = res.ok ? await res.json() : {};
    const s = String(v.database_specific?.severity ?? 'UNKNOWN').toUpperCase();
    severityCache.set(id, RANK[s] ? s : 'UNKNOWN');
  }
  return severityCache.get(id);
}
let failing = 0;
let warnings = 0;
for (let i = 0; i < list.length; i += 500) {
  const batch = list.slice(i, i + 500);
  const body = await post('https://api.osv.dev/v1/querybatch',
    { queries: batch.map((c) => ({ package: { ecosystem: 'Maven', name: c.name }, version: c.version })) });
  for (let k = 0; k < body.results.length; k++) {
    for (const v of body.results[k].vulns ?? []) {
      const sev = await severity(v.id);
      const fail = RANK[sev] >= RANK[failOn];
      if (fail) failing++; else warnings++;
      console.log(`${fail ? 'FAIL' : 'WARN'} ${batch[k].name}:${batch[k].version} ${v.id} severity=${sev}`);
    }
  }
}
console.log(`OSV.dev: ${list.length} Maven runtime dependencies checked; ${failing} advisories at or above ${failOn}, ${warnings} below (warnings)`);
process.exit(failing ? 1 : 0);
