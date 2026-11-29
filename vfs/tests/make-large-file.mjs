// SPDX-License-Identifier: GPL-3.0-only
// Batch 11: creates the local > 4 GiB live test file. Every 8-byte block holds its own offset
// (little-endian uint64), so a read at a wrong offset can't match by accident (unlike a zero-filled
// file). Default 4.5 GiB at %USERPROFILE%\HyperDrive-test-files\HD-Large\hd-4p5gib.bin. Upload it
// by hand to the test cloud(s); HyperDrive never writes to a provider.
//
//   node vfs/tests/make-large-file.mjs [file] [bytes]
import { createWriteStream, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const file = process.argv[2] ?? join(process.env.USERPROFILE ?? '.', 'HyperDrive-test-files', 'HD-Large', 'hd-4p5gib.bin');
const size = Number(process.argv[3] ?? 4.5 * 1024 ** 3);
if (size % 8 !== 0 || size <= 2 ** 32) throw new Error('size must be a multiple of 8 and larger than 4 GiB');
mkdirSync(dirname(file), { recursive: true });
const out = createWriteStream(file);
const CHUNK = 8 * 1024 * 1024;
let offset = 0;
const t0 = Date.now();
while (offset < size) {
  const n = Math.min(CHUNK, size - offset);
  const buf = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i += 8) buf.writeBigUInt64LE(BigInt(offset + i), i);
  if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
  offset += n;
}
await new Promise((r) => out.end(r));
console.log(`created ${file}: ${statSync(file).size} bytes in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
