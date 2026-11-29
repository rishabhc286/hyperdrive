// SPDX-License-Identifier: GPL-3.0-only
// Release gate (Batch 12): the tag (vX.Y.Z, from the argument or GITHUB_REF_NAME) must equal the
// project version of backend/pom.xml, agent/pom.xml and desktop/package.json exactly. SNAPSHOT or
// pre-release suffixes never match a release tag. Exit 1 with a clear message otherwise.
//
//   node tools/check-release-version.mjs [vX.Y.Z]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? '';
const m = /^v(\d+\.\d+\.\d+)$/.exec(tag);
if (!m) {
  console.error(`release tag must look like vX.Y.Z, got "${tag}"`);
  process.exit(1);
}
const want = m[1];
function pomVersion(file) {
  const xml = readFileSync(join(root, file), 'utf8').replace(/<parent>[\s\S]*?<\/parent>/, '');
  const v = /<version>\s*([^<\s]+)\s*<\/version>/.exec(xml);
  if (!v) throw new Error(`no project <version> in ${file}`);
  return v[1];
}
const versions = {
  'backend/pom.xml': pomVersion('backend/pom.xml'),
  'agent/pom.xml': pomVersion('agent/pom.xml'),
  'desktop/package.json': JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version
};
let ok = true;
for (const [file, v] of Object.entries(versions)) {
  const match = v === want;
  ok &&= match;
  console.log(`${match ? 'OK  ' : 'FAIL'} ${file}: ${v}${match ? '' : ` (tag wants ${want})`}`);
}
if (!ok) console.error(`tag ${tag} does not match the project versions; bump them (no -SNAPSHOT) before tagging`);
process.exit(ok ? 0 : 1);
