// SPDX-License-Identifier: GPL-3.0-only
// FAKE-provider streaming comparison (Batch 10.5) on a real WinFsp mount with the real agent and VFS:
// the fixture provider is given the latency and bandwidth measured live (~1 s to first byte,
// ~1.9 MiB/s), then the same workloads run with streaming off (= Batch 9/10 path) and on. Also checks
// byte-exactness and the 429 + Retry-After back-off. NOT live provider evidence.
//
//   node vfs/tests/stream-fixture-bench.mjs agent vfs/build/hyperdrive-vfs.exe
import { createReadStream, existsSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { BOX, DRIVE, MiB, checker, expected, freeLetter, mountAndPump, sleep, startAgent, startBackend, startVfs } from './lib/fixture-harness.mjs';

const agentDir = resolve(process.argv[2] ?? 'agent');
const exe = resolve(process.argv[3] ?? 'vfs/build/hyperdrive-vfs.exe');
const { check, failed } = checker();
const tokens = { google: `g-${randomBytes(16).toString('hex')}`, dropbox: `d-${randomBytes(16).toString('hex')}` };
const SIZE = 96 * MiB;
const FILES = [];
for (const mode of ['off', 'on']) {
  FILES.push({ account: BOX, id: `id:sb${mode}`, name: `box-${mode}.bin`, provider: 'DROPBOX', size: SIZE, seed: mode === 'off' ? 31 : 32, rev: mode === 'off' ? 'aa1b2c3d4e5' : 'ab1b2c3d4e5' });
  FILES.push({ account: DRIVE, id: `gsb${mode}`, name: `google-${mode}.bin`, provider: 'GOOGLE_DRIVE', size: SIZE, seed: mode === 'off' ? 41 : 42, rev: null });
}
FILES.push({ account: DRIVE, id: 'gsbrate', name: 'google-rate.bin', provider: 'GOOGLE_DRIVE', size: SIZE, seed: 43, rev: null });
const network = { latencyMs: 1000, bytesPerSecond: Math.round(1.9 * MiB) };

const backend = await startBackend(FILES);
const agent = await startAgent(agentDir, FILES, tokens, { network, logLevel: 'INFO' });
const state = await mountAndPump(agent, backend, tokens);
await agent.admin('/local/v1/cache/session', { userId: '22222222-3333-4444-8555-666666666666', key: randomBytes(32).toString('base64'), fresh: true, budgetBytes: 2 * 1024 * MiB });
const letter = freeLetter();
const vfs = startVfs(exe, agent.port, state.capability, letter);
await vfs.mounted;
const root = (await readdir(`${letter}:\\`)).sort();
const path = (f) => `${letter}:\\${root[f.account === BOX ? 0 : 1]}\\${f.name}`;
const setStreaming = (enabled) => agent.admin('/local/v1/vfs/streaming', { enabled, bufferBytesPerHandle: 64 * MiB, bufferBytesTotal: 256 * MiB, readAheadBytes: 16 * MiB });
const fixtureStats = () => agent.providerStats();

/** Sequential read of N MiB with buffered 64 KiB application reads, sampling bytes. */
async function sequential(f, mib) {
  const t0 = Date.now();
  let pos = 0;
  let ok = true;
  const h = createHash('sha256');
  await new Promise((res, rej) => {
    const s = createReadStream(path(f), { start: 0, end: mib * MiB - 1, highWaterMark: 64 * 1024 });
    s.on('data', (c) => { h.update(c); pos += c.length; });
    s.on('end', res);
    s.on('error', rej);
  });
  ok = h.digest('hex') === createHash('sha256').update(expected(f.seed, 0, mib * MiB)).digest('hex');
  return { secs: (Date.now() - t0) / 1000, ok, bytes: pos };
}

/** 8 scattered 4 KiB reads (random access: no read-ahead expected). */
async function scattered(f) {
  const h = await open(path(f), 'r');
  const times = [];
  let ok = true;
  for (let i = 0; i < 8; i++) {
    const at = 40 * MiB + i * 6 * MiB + 12345;
    const b = Buffer.alloc(4096);
    const t0 = Date.now();
    await h.read(b, 0, 4096, at);
    times.push(Date.now() - t0);
    ok &&= b.equals(expected(f.seed, at, 4096));
  }
  await h.close();
  times.sort((a, b) => a - b);
  return { median: times[4], ok };
}

const results = {};
for (const mode of ['off', 'on']) {
  await setStreaming(mode === 'on');
  for (const provider of ['DROPBOX', 'GOOGLE_DRIVE']) {
    const f = FILES.find((x) => x.provider === provider && x.name.endsWith(`-${mode}.bin`));
    const before = await fixtureStats();
    const seq = await sequential(f, 24);
    const mid = await fixtureStats();
    const sc = await scattered(f);
    const after = await fixtureStats();
    results[`${provider} ${mode}`] = { seq, sc, seqRequests: mid.contentRequests - before.contentRequests, seqBytes: mid.bytesServed - before.bytesServed, scRequests: after.contentRequests - mid.contentRequests };
    check(`${provider} streaming ${mode}: 24 MiB sequential read is byte-exact (SHA-256)`, seq.ok);
    check(`${provider} streaming ${mode}: scattered reads exact`, sc.ok);
    console.log(`INFO ${provider} streaming ${mode}: sequential 24 MiB in 64 KiB reads ${(24 / seq.secs).toFixed(2)} MiB/s (${seq.secs.toFixed(1)} s, ${results[`${provider} ${mode}`].seqRequests} provider requests, ${(results[`${provider} ${mode}`].seqBytes / MiB).toFixed(1)} MiB fetched); scattered 4 KiB median ${sc.median} ms (${results[`${provider} ${mode}`].scRequests} requests)`);
  }
}
const g = results['GOOGLE_DRIVE on'];
const gOff = results['GOOGLE_DRIVE off'];
check('Google: streaming makes sequential reading faster', g.seq.secs < gOff.seq.secs, `${gOff.seq.secs.toFixed(1)} s -> ${g.seq.secs.toFixed(1)} s`);
check('Google: far fewer provider requests', g.seqRequests < gOff.seqRequests / 4, `${gOff.seqRequests} -> ${g.seqRequests}`);
check('read-ahead fetched at most the window beyond what was read', g.seqBytes <= 24 * MiB + 16 * MiB + MiB, `${(g.seqBytes / MiB).toFixed(1)} MiB for 24 MiB read`);
const max = (await fixtureStats()).maxInFlight;
check('provider requests in flight stayed bounded', max <= 6, `max ${max}`);

const statsAfter = (await agent.call('GET', '/local/v1/vfs/status')).body.reads.streaming;
console.log(`INFO streaming counters: requested ${(statsAfter.bytesRequested / MiB).toFixed(1)} MiB, from memory ${(statsAfter.bytesFromBuffer / MiB).toFixed(1)} MiB, read-ahead fetched ${(statsAfter.readAheadBytesFetched / MiB).toFixed(1)} MiB, wasted ${(statsAfter.readAheadBytesWasted / MiB).toFixed(1)} MiB, held now ${(statsAfter.bytesHeld / MiB).toFixed(1)} MiB, back-offs ${statsAfter.readAheadBackoffs}`);

vfs.proc.stdin.write('unmount\n');
await Promise.race([vfs.exited, sleep(20000)]);
check('unmounted cleanly', !existsSync(`${letter}:\\`));
const held = (await agent.call('GET', '/local/v1/vfs/status')).body.reads.streaming.bytesHeld;
check('all buffer memory released after unmount (revoke)', held === 0 || held === undefined, `${held}`);
state.pumping = false;
await agent.admin('/local/v1/vfs/mount/revoke', {}).catch(() => undefined);
const heldAfterRevoke = (await agent.call('GET', '/local/v1/vfs/status')).body.reads.streaming.bytesHeld;
check('buffer memory is zero after revoke', heldAfterRevoke === 0, `${heldAfterRevoke}`);
agent.proc.stdin.end();
await Promise.race([agent.exited, sleep(15000)]);
await backend.stop();
// --- Phase 2: rate limits (429 + Retry-After) from the fake provider, streaming on ---
// Retry-After 1 s: absorbed by the provider reader's own bounded retry (<= 2 s), reads stay exact.
// Retry-After 60 s: too long to wait inside a read; read-ahead must back off for the account.
for (const retryAfterSeconds of [1, 60]) {
  const rateFiles = [FILES.find((x) => x.id === 'gsbrate')];
  const backend2 = await startBackend(rateFiles);
  const agent2 = await startAgent(agentDir, rateFiles, tokens, { network: { latencyMs: 100, bytesPerSecond: 0, rateLimitEvery: 4, retryAfterSeconds } });
  const state2 = await mountAndPump(agent2, backend2, tokens);
  const letter2 = freeLetter();
  const vfs2 = startVfs(exe, agent2.port, state2.capability, letter2);
  await vfs2.mounted;
  const root2 = (await readdir(`${letter2}:\\`)).sort();
  const p2 = `${letter2}:\\${root2.find((n) => n.startsWith('Google'))}\\google-rate.bin`;
  const t0 = Date.now();
  const h = createHash('sha256');
  let err = null;
  await new Promise((res) => {
    const st = createReadStream(p2, { start: 0, end: 16 * MiB - 1, highWaterMark: 64 * 1024 });
    st.on('data', (c) => h.update(c));
    st.on('end', res);
    st.on('error', (e) => { err = e.code; res(); });
  });
  const exact = !err && h.digest('hex') === createHash('sha256').update(expected(rateFiles[0].seed, 0, 16 * MiB)).digest('hex');
  const ps = await agent2.providerStats();
  const st2 = (await agent2.call('GET', '/local/v1/vfs/status')).body.reads.streaming;
  if (retryAfterSeconds <= 2) {
    check('429 + Retry-After 1 s: reads complete byte-exact (bounded provider retry honours Retry-After)', exact, err ?? `${((Date.now() - t0) / 1000).toFixed(1)} s, ${ps.rateLimited} rate-limited answers`);
  } else {
    check('429 + Retry-After 60 s: read-ahead backed off for the account', st2.readAheadBackoffs > 0, `${st2.readAheadBackoffs} back-offs, ${ps.rateLimited} rate-limited answers`);
    console.log(`INFO Retry-After 60 s: foreground result ${exact ? 'byte-exact' : `error ${err} (a provider rate limit surfaces to the app as a read error, as before)`}`);
  }
  check(`429 Retry-After ${retryAfterSeconds} s: no retry storm (requests bounded)`, ps.contentRequests <= 2 * (16 * MiB / (512 * 1024)) + 10, `${ps.contentRequests} provider requests for 16 MiB`);
  vfs2.proc.stdin.write('unmount\n');
  await Promise.race([vfs2.exited, sleep(20000)]);
  state2.pumping = false;
  await agent2.admin('/local/v1/vfs/mount/revoke', {}).catch(() => undefined);
  agent2.proc.stdin.end();
  await Promise.race([agent2.exited, sleep(15000)]);
  await backend2.stop();
}
console.log(`${failed() === 0 ? 'OK' : 'FAILED'}: ${failed()} failed -- FAKE provider (latency ${network.latencyMs} ms, ${(network.bytesPerSecond / MiB).toFixed(1)} MiB/s), not live`);
process.exit(failed() === 0 ? 0 : 1);
