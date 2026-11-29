// SPDX-License-Identifier: GPL-3.0-only
// Batch 11: (re)creates the zero-byte live test file hd-empty.bin locally and checks it, so it can
// be uploaded by hand to the test Dropbox (and Drive) under HyperDrive-test-files/HD-Test/.
// HyperDrive itself never writes to a cloud provider; this script touches only the local folder.
//
//   node vfs/tests/make-hd-empty.mjs [localHdTestFolder]
//   default folder: %USERPROFILE%\HyperDrive-test-files\HD-Test
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2] ?? join(process.env.USERPROFILE ?? '.', 'HyperDrive-test-files', 'HD-Test');
mkdirSync(folder, { recursive: true });
const file = join(folder, 'hd-empty.bin');
if (!existsSync(file) || statSync(file).size !== 0) {
  writeFileSync(file, Buffer.alloc(0));
  console.log(`created ${file}`);
} else {
  console.log(`exists ${file}`);
}
const size = statSync(file).size;
const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
const ok = size === 0 && sha === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
console.log(`${ok ? 'OK' : 'FAIL'}: size ${size} bytes, sha256 ${sha}`);
process.exit(ok ? 0 : 1);
