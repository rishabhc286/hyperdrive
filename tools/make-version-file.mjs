// SPDX-License-Identifier: GPL-3.0-only
// Batch 20 (ADR 0012): writes the version.json attached to a release, which the app's update check
// reads. The minimum supported version is in tools/minimum-supported-version.txt; the owner raises it
// on purpose (the app then warns older versions; it never blocks them).
//
//   node tools/make-version-file.mjs vX.Y.Z <output file>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [tag = '', out] = process.argv.slice(2);
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const latest = tag.replace(/^v/, '');
const minimumSupported = readFileSync(join(import.meta.dirname, 'minimum-supported-version.txt'), 'utf8').trim();
if (!tag.startsWith('v') || !out) {
  console.error('usage: make-version-file.mjs vX.Y.Z <output file>');
  process.exit(1);
}
for (const v of [latest, minimumSupported]) {
  if (!VERSION.test(v)) {
    console.error(`not a plain X.Y.Z version: "${v}"`);
    process.exit(1);
  }
}
const [a, b] = [minimumSupported, latest].map((v) => v.split('.').map(Number));
if ((a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0) {
  console.error(`the minimum supported version ${minimumSupported} is newer than ${latest}`);
  process.exit(1);
}
const releases = 'https://github.com/rishabhc286/hyperdrive/releases';
const file = {
  schema: 1,
  latest,
  minimumSupported,
  downloadPage: `${releases}/latest`,
  releaseNotes: `${releases}/tag/${tag}`,
  publishedAt: new Date().toISOString().slice(0, 10)
};
writeFileSync(out, JSON.stringify(file, null, 2) + '\n');
console.log(JSON.stringify(file));
