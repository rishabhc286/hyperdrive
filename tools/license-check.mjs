// SPDX-License-Identifier: GPL-3.0-only
// Batch 11 license check: reads the license each runtime dependency DECLARES and classifies it for
// compatibility with distributing HyperDrive under GPL-3.0-only.
//   Maven: coordinates from `mvn dependency:list` files; licenses from the POMs in the local Maven
//          repository (~/.m2), following <parent> POMs when a POM declares none.
//   npm:   the desktop's production dependency tree (package-lock.json "dev": false entries) and
//          the "license" field of each installed package.json.
// Declared licenses only: this is not a legal review of every file in every package.
//
//   node tools/license-check.mjs [--strict] <desktopDir|""> <dependency-list.txt>...
// --strict (CI, Batch 12): exit 1 when any dependency is REVIEW or UNKNOWN.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const COMPATIBLE = [
  /apache.{0,30}\b2(\.0)?\b/i, /\bmit\b/i, /\bbsd\b/i, /\bisc\b/i, /eclipse distribution/i, /\bedl\b/i,
  /public domain|cc0/i, /\bunlicense\b/i, /\bzlib\b/i, /\blgpl\b|lesser general public/i, /\bgpl-3|gnu general public license v3|gplv3/i,
  /mozilla public license,? (version )?2|\bmpl-?2/i, /eclipse public license - v ?2|\bepl[- ]?2/i,
  /universal permissive|\bupl\b/i, /python software foundation/i, /blueoak/i, /0bsd/i
];
const REVIEW = [/eclipse public license (- )?v?1|epl-?1/i, /cddl/i, /mozilla public license,? (version )?1|\bmpl-?1\.1/i];
const classify = (l) => (!l ? 'UNKNOWN' : REVIEW.some((r) => r.test(l)) ? 'REVIEW' : COMPATIBLE.some((r) => r.test(l)) ? 'OK' : 'UNKNOWN');

const m2 = join(homedir(), '.m2', 'repository');
function pomLicenses(group, artifact, version, depth = 0) {
  const pom = join(m2, ...group.split('.'), artifact, version, `${artifact}-${version}.pom`);
  if (!existsSync(pom) || depth > 6) return null;
  const xml = readFileSync(pom, 'utf8');
  const block = /<licenses>([\s\S]*?)<\/licenses>/.exec(xml);
  if (block) return [...block[1].matchAll(/<name>\s*([^<]+?)\s*<\/name>/g)].map((m) => m[1]).join(' / ');
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(xml);
  if (!parent) return null;
  const get = (tag) => new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`).exec(parent[1])?.[1];
  return pomLicenses(get('groupId'), get('artifactId'), get('version'), depth + 1);
}

const rows = [];
const cli = process.argv.slice(2);
const strict = cli.includes('--strict');
const [desktopDir, ...depFiles] = cli.filter((a) => a !== '--strict');
const seen = new Set();
for (const file of depFiles) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([\w.-]+):([\w.-]+):(?:jar|pom)(?::[\w.-]+)?:([\w.+-]+):(compile|runtime)/.exec(line);
    if (!m || seen.has(`${m[1]}:${m[2]}`)) continue;
    seen.add(`${m[1]}:${m[2]}`);
    const lic = pomLicenses(m[1], m[2], m[3]);
    rows.push({ eco: 'maven', name: `${m[1]}:${m[2]}:${m[3]}`, license: lic ?? '', status: classify(lic) });
  }
}
if (desktopDir) {
  const lock = JSON.parse(readFileSync(join(desktopDir, 'package-lock.json'), 'utf8'));
  for (const [path, info] of Object.entries(lock.packages ?? {})) {
    if (!path || info.dev || info.devOptional) continue;
    const pj = join(desktopDir, path, 'package.json');
    const lic = existsSync(pj) ? JSON.parse(readFileSync(pj, 'utf8')).license ?? '' : info.license ?? '';
    rows.push({ eco: 'npm', name: `${path.replace(/^.*node_modules\//, '')}@${info.version}`, license: String(lic), status: classify(String(lic)) });
  }
}
for (const r of rows.filter((x) => x.status !== 'OK')) console.log(`${r.status} ${r.eco} ${r.name}: ${r.license || '(none declared)'}`);
const count = (s) => rows.filter((r) => r.status === s).length;
console.log(`licenses: ${rows.length} runtime dependencies; OK ${count('OK')}, REVIEW ${count('REVIEW')}, UNKNOWN ${count('UNKNOWN')}`);
process.exit(strict && count('OK') !== rows.length ? 1 : 0);
