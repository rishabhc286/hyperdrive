// SPDX-License-Identifier: GPL-3.0-only
// FAKE-provider paced playback check (Batch 10.7): the same paced reader as video-bench.mjs (reads
// like a player at the video's bitrate, keeping ~2 s buffered; counts stalls) against a real agent +
// VFS + WinFsp mount and the TEST-ONLY fixture provider with a live-like network model (1 s to first
// byte, 1.9 MiB/s per response). Cold: the encrypted cache is cleared first. NOT live evidence.
//
//   node vfs/tests/paced-fixture-check.mjs agent vfs/build/hyperdrive-vfs.exe <video> <durationSeconds> [seconds]
import { open, readdir, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { statSync } from 'node:fs';
import { DRIVE, BOX, checker, freeLetter, mountAndPump, sleep, startAgent, startBackend, startVfs } from './lib/fixture-harness.mjs';

const agentDir = resolve(process.argv[2] ?? 'agent');
const exe = resolve(process.argv[3] ?? 'vfs/build/hyperdrive-vfs.exe');
const video = resolve(process.argv[4]);
const duration = Number(process.argv[5]);
const seconds = Number(process.argv[6] ?? 120);
const { check, failed } = checker();
const tokens = { google: `g-${randomBytes(16).toString('hex')}`, dropbox: `d-${randomBytes(16).toString('hex')}` };
const size = statSync(video).size;
const FILES = [
  { account: DRIVE, id: 'gvid', name: `g-${basename(video)}`, provider: 'GOOGLE_DRIVE', size, rev: null, source: video },
  { account: BOX, id: 'id:vid', name: `d-${basename(video)}`, provider: 'DROPBOX', size, rev: 'abc1234567', source: video }
];

async function paced(path) {
  const bitrate = (await stat(path)).size / duration;
  const piece = Math.ceil(bitrate * 0.5);
  const h = await open(path, 'r');
  const buf = Buffer.alloc(piece);
  let buffered = 0, stalls = 0, stallSeconds = 0, pos = 0, startup = null;
  const t0 = Date.now();
  let last = t0;
  while ((Date.now() - t0) / 1000 < seconds && pos < size) {
    const { bytesRead } = await h.read(buf, 0, piece, pos);
    pos += bytesRead;
    const now = Date.now();
    const elapsed = (now - last) / 1000;
    last = now;
    if (startup === null) startup = (now - t0) / 1000;
    else {
      buffered -= elapsed;
      if (buffered < 0) { stalls++; stallSeconds += -buffered; buffered = 0; }
    }
    buffered += bytesRead / bitrate;
    if (buffered > 2) { await sleep((buffered - 2) * 1000); buffered = 2; last = Date.now(); }
  }
  await h.close();
  return { startup, stalls, stallSeconds };
}

const backend = await startBackend(FILES);
const agent = await startAgent(agentDir, FILES, tokens, { network: { latencyMs: Number(process.env.HD_LATENCY ?? 1000), bytesPerSecond: Number(process.env.HD_BPS ?? Math.round(1.9 * 1024 * 1024)) }, logLevel: process.env.HD_LOG ?? 'INFO' });
const state = await mountAndPump(agent, backend, tokens);
await agent.admin('/local/v1/cache/session', { userId: '22222222-3333-4444-8555-666666666666', key: randomBytes(32).toString('base64'), fresh: true, budgetBytes: 2 * 1024 * 1024 * 1024 });
const letter = freeLetter();
const vfs = startVfs(exe, agent.port, state.capability, letter);
await vfs.mounted;
const root = (await readdir(`${letter}:\\`)).sort();
for (const f of FILES.filter((x) => (process.env.HD_ONLY ?? x.provider) === x.provider)) {
  await agent.admin('/local/v1/cache/clear', {}).catch(() => undefined);
  const r = await paced(`${letter}:\\${root[f.account === BOX ? 0 : 1]}\\${f.name}`);
  console.log(`INFO ${f.provider} paced ${seconds} s: start-up ${r.startup.toFixed(1)} s; stalls ${r.stalls} (${r.stallSeconds.toFixed(1)} s stalled)`);
  check(`${f.provider}: paced playback within the line rate has no long stalls`, r.stallSeconds < 3, `${r.stalls} stalls`);
}
if (process.env.HD_AGENT_LOG) (await import('node:fs')).writeFileSync(process.env.HD_AGENT_LOG, agent.err);
vfs.proc.stdin.write('unmount\n');
await Promise.race([vfs.exited, sleep(20000)]);
state.pumping = false;
await agent.admin('/local/v1/vfs/mount/revoke', {}).catch(() => undefined);
agent.proc.stdin.end();
await Promise.race([agent.exited, sleep(15000)]);
await backend.stop();
console.log(`${failed() === 0 ? 'OK' : 'FAILED'}: ${failed()} failed -- FAKE provider, not live`);
process.exit(failed() === 0 ? 0 : 1);
