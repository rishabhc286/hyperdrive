// SPDX-License-Identifier: GPL-3.0-only
// Batch 11 secret scan: regex patterns over the tracked working tree and the full git history
// (`git log -p --all`). Reports file, line/commit and pattern name only; NEVER the matched value.
// Values that are obviously synthetic test data (a single repeated character, "fake", "test",
// "example") are reported separately as fixtures. Exit code 1 when a non-fixture finding remains.
//
//   node tools/secret-scan.mjs [repoDir]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = process.argv[2] ?? '.';
const PATTERNS = [
  ['google-oauth-client-secret', /GOCSPX-[A-Za-z0-9_-]{20,}/g],
  ['google-api-key', /AIza[0-9A-Za-z_-]{35}/g],
  ['google-oauth-access-token', /ya29\.[0-9A-Za-z_-]{20,}/g],
  ['google-oauth-refresh-token', /\b1\/\/0[0-9A-Za-z_-]{30,}/g],
  ['dropbox-access-token', /\bsl\.[A-Za-z0-9_-]{60,}/g],
  ['hyperdrive-token', /\bhd[armvfh]_[A-Za-z0-9_-]{43}\b/g],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['hardcoded-password', /(?:password|passwd|secret|client_secret)\s*[:=]\s*["'][^"'\s$]{8,}["']/gi]
];
const FIXTURE = /^(.)\1+$|fake|test|example|dummy|placeholder|changeme|xxxx/i;
const fixtureValue = (v) => {
  const body = v.replace(/^[a-z]+[_.-]|^GOCSPX-|^AIza|^ya29\.|^sl\./i, '');
  return FIXTURE.test(body) || /^(.)\1{10,}/.test(body) || new Set(body).size < 5;
};
const findings = [];
const fixtures = [];
function scanText(text, where) {
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [name, re] of PATTERNS) {
      for (const m of line.matchAll(re)) {
        (fixtureValue(m[0]) || /\btest|fixture|example/i.test(where) ? fixtures : findings).push(`${name} at ${where}:${i + 1}`);
      }
    }
  });
}
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1024 * 1024 * 1024 }).toString();

// 1. Tracked files that should never be committed.
const tracked = git('ls-files').split(/\r?\n/).filter(Boolean);
for (const f of tracked) {
  if (/(^|\/)\.env(\.|$)(?!example)/.test(f) || /\.(pem|p12|pfx|key)$/.test(f) || /CLAUDE\.md$/.test(f)) {
    findings.push(`forbidden-file tracked: ${f}`);
  }
}
// 2. Working tree (tracked files).
for (const f of tracked) {
  let text;
  try {
    const buf = readFileSync(join(repo, f));
    if (buf.includes(0)) continue; // binary
    text = buf.toString('utf8');
  } catch {
    continue;
  }
  scanText(text, `tree:${f}`);
}
// 3. Full history: added lines of every commit.
const log = git('log', '-p', '--all', '--no-color', '--format=commit %h');
let commit = '?';
let file = '?';
let lineNo = 0;
for (const line of log.split(/\r?\n/)) {
  if (line.startsWith('commit ')) { commit = line.slice(7); continue; }
  if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
  if (hunk) { lineNo = Number(hunk[1]) - 1; continue; }
  if (line.startsWith('+') && !line.startsWith('+++')) {
    lineNo++;
    for (const [name, re] of PATTERNS) {
      for (const m of line.matchAll(re)) {
        const where = `history:${commit}:${file}:${lineNo}`;
        (fixtureValue(m[0]) || /\btest|fixture|example/i.test(file) ? fixtures : findings).push(`${name} at ${where}`);
      }
    }
  } else if (!line.startsWith('-')) {
    lineNo++;
  }
}
const uniq = (a) => [...new Set(a)];
for (const f of uniq(findings)) console.log(`FINDING ${f}`);
console.log(`secret scan: ${tracked.length} tracked files + full history; ${uniq(findings).length} findings, ${uniq(fixtures).length} synthetic test values (not printed individually)`);
process.exit(findings.length ? 1 : 0);
