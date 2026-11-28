// SPDX-License-Identifier: GPL-3.0-only
// LIVE latency measurement (Batch 10) through the mounted drive: cost of opening a file, of the
// first read, of further small reads at scattered offsets, and of a sequential read. Uses only the
// user's non-sensitive test files; records timings and byte counts, never contents.
//
//   node vfs/tests/live-latency-check.mjs <drive letter> [parent folder]
import { open, readdir } from 'node:fs/promises';

const letter = (process.argv[2] ?? 'H').replace(':', '').toUpperCase();
const parent = process.argv[3] ? `${process.argv[3]}\\` : '';
const top = (await readdir(`${letter}:\\`)).sort();
const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
for (const dir of top) {
  const base = `${letter}:\\${dir}\\${parent}HD-Test`;
  const provider = dir.startsWith('Google') ? 'Google Drive' : 'Dropbox';
  // A file not read before in this run (Windows may still hold earlier reads in its own cache).
  const path = `${base}\\hd-test.wav`;
  let t0 = process.hrtime.bigint();
  const h = await open(path, 'r');
  const openMs = ms(t0);
  const b = Buffer.alloc(4096);
  t0 = process.hrtime.bigint();
  await h.read(b, 0, 4096, 3_000_000);
  const firstMs = ms(t0);
  const reads = [];
  for (let i = 0; i < 10; i++) {
    const at = 300_000 + i * 650_000; // scattered, outside each other's read-ahead
    t0 = process.hrtime.bigint();
    await h.read(b, 0, 4096, at);
    reads.push(ms(t0));
  }
  await h.close();
  // Sequential 2 MiB with 64 KiB application reads on a fresh handle, from a region not read yet.
  const h2 = await open(`${base}\\hd-5mib.bin`, 'r');
  const big = Buffer.alloc(64 * 1024);
  t0 = process.hrtime.bigint();
  for (let off = 3 * 1024 * 1024; off < 5 * 1024 * 1024; off += big.length) await h2.read(big, 0, big.length, off);
  const seqMs = ms(t0);
  await h2.close();
  console.log(`${provider}: open ${openMs.toFixed(0)} ms; first 4 KiB read ${firstMs.toFixed(0)} ms; scattered 4 KiB reads median ${median(reads).toFixed(0)} ms (min ${Math.min(...reads).toFixed(0)}, max ${Math.max(...reads).toFixed(0)}); sequential 2 MiB in 64 KiB reads ${seqMs.toFixed(0)} ms = ${(2 / (seqMs / 1000)).toFixed(2)} MiB/s`);
}
