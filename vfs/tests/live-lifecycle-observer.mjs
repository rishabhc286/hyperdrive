// SPDX-License-Identifier: GPL-3.0-only
// LIVE lifecycle observer (Batch 10): keeps reading a large test file through the mounted drive
// (uncached Google Drive by default, so reads really go to the provider) and logs, with timestamps,
// what happens when the user unmounts, signs out, disconnects, turns the network off/on or kills
// the app. Records only timings, byte counts and error codes; never contents.
//
//   node vfs/tests/live-lifecycle-observer.mjs <path of a large test file on the drive> [seconds]
import { open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const path = process.argv[2];
const seconds = Number(process.argv[3] ?? 120);
const letter = path.slice(0, 2);
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s`;
const procs = () => {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      '"vfs=$(@(Get-Process hyperdrive-vfs -ErrorAction SilentlyContinue).Count) agentJvm=$(@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq \'java.exe\' -and $_.CommandLine -like \'*hyperdrive-agent*\' }).Count)"']).toString().trim();
    return out;
  } catch {
    return 'unknown';
  }
};
console.log(`${stamp()} start: ${letter} mounted=${existsSync(`${letter}\\`)} ${procs()}`);
let lastState = '';
let ok = 0;
let failures = 0;
let offset = 0;
const size = 7_056_044;
while (Date.now() - t0 < seconds * 1000) {
  const mounted = existsSync(`${letter}\\`);
  if (!mounted) {
    if (lastState !== 'unmounted') console.log(`${stamp()} drive ${letter} is gone ${procs()}`);
    lastState = 'unmounted';
    await new Promise((r) => setTimeout(r, 1000));
    continue;
  }
  const r0 = Date.now();
  try {
    const h = await open(path, 'r');
    const b = Buffer.alloc(256 * 1024);
    const { bytesRead } = await h.read(b, 0, b.length, offset);
    await h.close();
    offset = (offset + 1_000_003) % (size - b.length); // a new region each time (beyond Windows' cache)
    ok++;
    const state = 'reading';
    if (state !== lastState) console.log(`${stamp()} reads succeed (${bytesRead} B in ${Date.now() - r0} ms)`);
    lastState = state;
  } catch (e) {
    failures++;
    const state = `error:${e.code}`;
    if (state !== lastState) console.log(`${stamp()} read failed after ${Date.now() - r0} ms: ${e.code} ${procs()}`);
    lastState = state;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
console.log(`${stamp()} end: ${ok} reads ok, ${failures} failed; mounted=${existsSync(`${letter}\\`)} ${procs()}`);
