// SPDX-License-Identifier: GPL-3.0-only
// FAKE-provider VLC check (Batch 10.5): a local video served by the TEST-ONLY fixture provider with a
// live-like network model (1 s to first byte, 1.9 MiB/s), real agent + VFS + WinFsp mount. VLC
// (no audio/video devices) opens the file from the start and with a seek; reports time to VLC's
// first decoded picture with streaming off and on. NOT live provider evidence.
//
//   node vfs/tests/vlc-seek-check.mjs agent vfs/build/hyperdrive-vfs.exe <video file> [seekSeconds] [modes]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { DRIVE, BOX, checker, freeLetter, mountAndPump, sleep, startAgent, startBackend, startVfs, workingSet } from './lib/fixture-harness.mjs';

const agentDir = resolve(process.argv[2] ?? 'agent');
const exe = resolve(process.argv[3] ?? 'vfs/build/hyperdrive-vfs.exe');
const video = resolve(process.argv[4]);
const seek = Number(process.argv[5] ?? 298);
const modes = (process.argv[6] ?? 'off,on').split(',');
const { check, failed } = checker();
const vlc = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe').'(default)'"]).toString().trim();
const tokens = { google: `g-${randomBytes(16).toString('hex')}`, dropbox: `d-${randomBytes(16).toString('hex')}` };
const size = statSync(video).size;
const FILES = [
  { account: DRIVE, id: 'gvid', name: `g-${basename(video)}`, provider: 'GOOGLE_DRIVE', size, rev: process.env.HD_GOOGLE_NO_REV ? null : 'gHeadRev0001', source: video }, // Batch 25: real Drive files have a headRevisionId
  { account: BOX, id: 'id:vid', name: `d-${basename(video)}`, provider: 'DROPBOX', size, rev: 'abc1234567', source: video }
];

function firstPicture(path, startTime, limitS = Number(process.env.HD_LIMIT ?? 120)) {
  return new Promise((done) => {
    const t0 = Date.now();
    // Frame proof: VLC's scene filter writes every 6th displayed frame as a PNG (software decoding,
    // which the filter needs). The first file = the first frame really decoded and displayed; the log
    // line "Received first picture" alone proved unreliable (missing on some fast, correct runs).
    const dir = mkdtempSync(join(tmpdir(), 'hd-vlc-'));
    const p = spawn(vlc, ['-I', 'dummy', '--aout=dummy', '--vout=dummy', '--avcodec-hw=none', '--video-filter=scene', '--scene-format=png', '--scene-ratio=6', `--scene-path=${dir}`, '--scene-prefix=f', '-vv', '--no-video-title-show', ...(process.env.HD_VLC_ARGS ? process.env.HD_VLC_ARGS.split(' ') : []), `--start-time=${startTime}`, path, 'vlc://quit'], { windowsHide: true });
    const poll = setInterval(() => {
      if (readdirSync(dir).some((n) => n.endsWith('.png'))) finish((Date.now() - t0) / 1000);
    }, 100);
    let buf = '';
    let full = '';
    let finished = false;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      p.kill();
      setTimeout(() => rmSync(dir, { recursive: true, force: true }), 2000);
      if (process.env.HD_VLC_LOG) writeFileSync(`${process.env.HD_VLC_LOG}-${startTime}.log`, full);
      done(v);
    };
    const on = (c) => {
      if (process.env.HD_VLC_LOG) full += `${((Date.now() - t0) / 1000).toFixed(2)} ${c.toString()}`;
      buf = (buf + c.toString()).slice(-4096);
    };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('exit', () => finish(null));
    setTimeout(() => finish(null), limitS * 1000);
  });
}

/**
 * Batch 10.7 metrics around one VLC run: provider requests/bytes as the fixture provider served them,
 * bytes the agent returned to the drive, read amplification, peak streaming-buffer memory and peak
 * agent working set (sampled), after a short settle for fetches that finish after VLC exits.
 */
async function measured(label, run) {
  const MiB = 1024 * 1024;
  const fx0 = await agent.providerStats();
  const st0 = await agent.stats();
  let peakBuf = 0;
  let peakWs = 0;
  let sampling = true;
  const sampler = (async () => {
    let i = 0;
    while (sampling) {
      const st = await agent.stats().catch(() => null);
      if (st?.streaming) peakBuf = Math.max(peakBuf, st.streaming.bytesHeld);
      if (i++ % 5 === 0) peakWs = Math.max(peakWs, (await workingSet(agent.proc.pid)) ?? 0);
      await sleep(200);
    }
  })();
  const result = await run();
  await sleep(3000);
  sampling = false;
  await sampler;
  const fx1 = await agent.providerStats();
  const st1 = await agent.stats();
  const served = fx1.bytesServed - fx0.bytesServed;
  const returned = st1.bytesReturned - st0.bytesReturned;
  console.log(`METRIC ${label}: firstFrame=${result ?? 'none'} s providerRequests=${fx1.contentRequests - fx0.contentRequests} providerMiB=${(served / MiB).toFixed(2)} returnedMiB=${(returned / MiB).toFixed(2)} amplification=${returned ? (served / returned).toFixed(2) : 'n/a'} opens=${st1.opens - st0.opens} peakBufferMiB=${(peakBuf / MiB).toFixed(1)} peakAgentWorkingSetMiB=${(peakWs / MiB).toFixed(0)}`);
  return result;
}

const backend = await startBackend(FILES);
const agent = await startAgent(agentDir, FILES, tokens, { network: { latencyMs: Number(process.env.HD_LATENCY ?? 1000), bytesPerSecond: Number(process.env.HD_BPS ?? Math.round(1.9 * 1024 * 1024)), sharedLine: process.env.HD_SHARED === '1' }, logLevel: process.env.HD_LOG ?? 'INFO' });
const state = await mountAndPump(agent, backend, tokens);
await agent.admin('/local/v1/cache/session', { userId: '22222222-3333-4444-8555-666666666666', key: randomBytes(32).toString('base64'), fresh: true, budgetBytes: 2 * 1024 * 1024 * 1024 });
const letter = freeLetter();
const vfs = startVfs(exe, agent.port, state.capability, letter);
await vfs.mounted;
const root = (await readdir(`${letter}:\\`)).sort();
for (const mode of modes) {
  await agent.admin('/local/v1/vfs/streaming', { enabled: mode === 'on', bufferBytesPerHandle: 64 << 20, bufferBytesTotal: 256 << 20, readAheadBytes: 16 << 20 });
  for (const f of FILES.filter((x) => (process.env.HD_ONLY ?? x.provider) === x.provider)) {
    const path = `${letter}:\\${root[f.account === BOX ? 0 : 1]}\\${f.name}`;
    // Dropbox: clear the persistent cache so every run is cold.
    await agent.admin('/local/v1/cache/clear', {}).catch(() => undefined);
    const start = await measured(`${f.provider} ${mode} start`, () => firstPicture(path, 0));
    await agent.admin('/local/v1/cache/clear', {}).catch(() => undefined);
    const seeked = await measured(`${f.provider} ${mode} seek`, () => firstPicture(path, seek));
    console.log(`INFO ${f.provider} streaming ${mode}: first picture from start ${start ?? 'none'} s, after --start-time=${seek} ${seeked ?? 'none'} s`);
    check(`${f.provider} streaming ${mode}: VLC shows a picture from the start`, start !== null);
    check(`${f.provider} streaming ${mode}: VLC shows a picture after a seek`, seeked !== null);
  }
}
if (process.env.HD_AGENT_LOG) writeFileSync(process.env.HD_AGENT_LOG, agent.err);
vfs.proc.stdin.write('unmount\n');
await Promise.race([vfs.exited, sleep(20000)]);
state.pumping = false;
await agent.admin('/local/v1/vfs/mount/revoke', {}).catch(() => undefined);
agent.proc.stdin.end();
await Promise.race([agent.exited, sleep(15000)]);
await backend.stop();
console.log(`${failed() === 0 ? 'OK' : 'FAILED'}: ${failed()} failed -- FAKE provider, not live`);
process.exit(failed() === 0 ? 0 : 1);
