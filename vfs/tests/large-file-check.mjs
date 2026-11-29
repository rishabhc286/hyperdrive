// SPDX-License-Identifier: GPL-3.0-only
// LIVE large-file check (Batch 11): compares ranged reads of a > 4 GiB file through the mounted
// drive with the local original: the start, both sides of the 4 GiB (2^32) boundary, a few offsets
// beyond it, and the last bytes. Reports sizes, offsets, timings and match/mismatch only; never
// contents. Reads ~1 MiB in total, so it doesn't download the whole file.
//
//   node vfs/tests/large-file-check.mjs <file on the drive> <local original>
import { open } from 'node:fs/promises';

const [drivePath, localPath] = process.argv.slice(2);
const GiB4 = 2 ** 32;
const d = await open(drivePath, 'r');
const l = await open(localPath, 'r');
const size = (await l.stat()).size;
const driveSize = (await d.stat()).size;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
check('file is larger than 4 GiB', size > GiB4, `${size} bytes`);
check('drive shows the same size', driveSize === size, `${driveSize} bytes`);
const ranges = [[0, 65536], [GiB4 - 65536, 65536], [GiB4 - 4096, 8192], [GiB4, 65536], [GiB4 + 123456789, 65536],
  [size - 65536, 65536], [size - 1, 1]].filter(([o, n]) => o >= 0 && o + n <= size);
for (const [offset, length] of ranges) {
  const a = Buffer.alloc(length);
  const b = Buffer.alloc(length);
  const t0 = Date.now();
  const { bytesRead } = await d.read(a, 0, length, offset);
  const ms = Date.now() - t0;
  await l.read(b, 0, length, offset);
  check(`bytes at offset ${offset} (+${length}) match the original`, bytesRead === length && a.equals(b), `${ms} ms`);
}
await d.close();
await l.close();
console.log(`${failed === 0 ? 'OK' : 'FAILED'}: ${failed} failed -- LIVE through the drive`);
process.exit(failed ? 1 : 0);
