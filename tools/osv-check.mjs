// SPDX-License-Identifier: GPL-3.0-only
// Batch 11 dependency vulnerability check: queries the public OSV.dev API (https://api.osv.dev,
// /v1/querybatch) for each Maven coordinate in `mvn dependency:list` output files. Sends only public
// package coordinates (group:artifact and version); no project or user data. Prints one line per
// dependency with known advisories, and a summary. Exit code 1 when any advisory is found.
//
//   node tools/osv-check.mjs <dependency-list.txt>...
import { readFileSync } from 'node:fs';

const coords = new Map();
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    // e.g. "   tools.jackson.core:jackson-databind:jar:3.0.1:compile -- module ..."
    const m = /^\s*([\w.-]+):([\w.-]+):(?:jar|pom|war)(?::[\w.-]+)?:([\w.+-]+):(compile|runtime)/.exec(line);
    if (m) coords.set(`${m[1]}:${m[2]}@${m[3]}`, { name: `${m[1]}:${m[2]}`, version: m[3] });
  }
}
const list = [...coords.values()];
const vulnerable = [];
for (let i = 0; i < list.length; i += 500) {
  const batch = list.slice(i, i + 500);
  const res = await fetch('https://api.osv.dev/v1/querybatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ queries: batch.map((c) => ({ package: { ecosystem: 'Maven', name: c.name }, version: c.version })) })
  });
  if (!res.ok) throw new Error(`OSV answered ${res.status}`);
  const body = await res.json();
  body.results.forEach((r, k) => {
    if (r.vulns?.length) vulnerable.push({ ...batch[k], ids: r.vulns.map((v) => v.id) });
  });
}
for (const v of vulnerable) console.log(`VULN ${v.name}:${v.version} ${v.ids.join(', ')}`);
console.log(`OSV.dev querybatch: ${list.length} Maven runtime dependencies checked, ${vulnerable.length} with known advisories`);
process.exit(vulnerable.length ? 1 : 0);
