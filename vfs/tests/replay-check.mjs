// SPDX-License-Identifier: GPL-3.0-only
// FAKE-provider replay check (Batch 10.5): replays a recorded read sequence ("off=N req=N" per line,
// e.g. extracted from the agent's DEBUG perf lines) against a mounted fixture copy of a local file and
// compares every answered byte with the local original. NOT live provider evidence.
//
//   node vfs/tests/replay-check.mjs agent vfs/build/hyperdrive-vfs.exe <local file> <reads.txt> [on|off] [GOOGLE_DRIVE|DROPBOX]
import { open, readdir } from 'node:fs/promises';
import { readFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { BOX, DRIVE, freeLetter, mountAndPump, sleep, startAgent, startBackend, startVfs } from './lib/fixture-harness.mjs';

const [agentArg, exeArg, fileArg, readsArg, mode = 'on', provider = 'GOOGLE_DRIVE'] = process.argv.slice(2);
const local = resolve(fileArg);
const size = statSync(local).size;
const reads = readFileSync(readsArg, 'utf8').split(/\r?\n/).map((l) => l.match(/off=(\d+) req=(\d+)/)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]);
const tokens = { google: `g-${randomBytes(16).toString('hex')}`, dropbox: `d-${randomBytes(16).toString('hex')}` };
const f = provider === 'DROPBOX'
  ? { account: BOX, id: 'id:rp', name: `r-${basename(local)}`, provider, size, rev: 'abc1234567', source: local }
  : { account: DRIVE, id: 'grp', name: `r-${basename(local)}`, provider, size, rev: null, source: local };
const backend = await startBackend([f]);
const agent = await startAgent(resolve(agentArg), [f], tokens, { network: { latencyMs: Number(process.env.HD_LATENCY ?? 1000), bytesPerSecond: Math.round(1.9 * 1024 * 1024) } });
const state = await mountAndPump(agent, backend, tokens);
await agent.admin('/local/v1/streaming'.replace('/local/v1/', '/local/v1/vfs/'), { enabled: mode === 'on', bufferBytesPerHandle: 64 << 20, bufferBytesTotal: 256 << 20, readAheadBytes: 16 << 20 });
const letter = freeLetter();
const vfs = startVfs(resolve(exeArg), agent.port, state.capability, letter);
await vfs.mounted;
const root = await readdir(`${letter}:\\`);
const path = `${letter}:\\${root.sort()[f.account === BOX ? 0 : 1]}\\${f.name}`;
const orig = await open(local, 'r');
const h = await open(path, 'r');
let bad = 0;
let i = 0;
const t0 = Date.now();
for (const [off, len] of reads) {
  const a = Buffer.alloc(len);
  const b = Buffer.alloc(len);
  const ra = await h.read(a, 0, len, off);
  const rb = await orig.read(b, 0, len, off);
  if (ra.bytesRead !== rb.bytesRead || !a.subarray(0, ra.bytesRead).equals(b.subarray(0, rb.bytesRead))) {
    bad++;
    if (bad <= 10) {
      let first = -1;
      for (let k = 0; k < Math.min(ra.bytesRead, rb.bytesRead); k++) if (a[k] !== b[k]) { first = k; break; }
      console.log(`MISMATCH read #${i} offset ${off} length ${len}: got ${ra.bytesRead} bytes, expected ${rb.bytesRead}; first differing byte at +${first}`);
    }
  }
  i++;
}
console.log(`${bad === 0 ? 'OK' : 'FAILED'}: ${reads.length} replayed reads, ${bad} mismatched (${provider}, streaming ${mode}, ${((Date.now() - t0) / 1000).toFixed(1)} s) -- FAKE provider`);
await h.close();
await orig.close();
vfs.proc.stdin.write('unmount\n');
await Promise.race([vfs.exited, sleep(20000)]);
state.pumping = false;
await agent.admin('/local/v1/vfs/mount/revoke', {}).catch(() => undefined);
agent.proc.stdin.end();
await Promise.race([agent.exited, sleep(15000)]);
await backend.stop();
process.exit(bad === 0 ? 0 : 1);
