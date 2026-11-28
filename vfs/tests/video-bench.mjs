// SPDX-License-Identifier: GPL-3.0-only
// Video benchmark (Batch 10.5) through the MOUNTED drive, per provider:
//  1. real VLC playback (dummy interface, no audio/video devices, software decoding): time to the
//     first frame actually decoded and displayed (proved by VLC's scene filter writing it as a PNG),
//     then frames and the longest gap over the next seconds; from the start and after a mid seek;
//  2. a paced playback simulation: read the file in order at its own average bitrate (0.5 s ticks,
//     2 s buffer target, the way a player consumes it) for N seconds, counting stalls (buffer empty).
// Uses only the test videos in HD-Stream; records timings, sizes and counts, never contents.
//
//   node vfs/tests/video-bench.mjs <label> <drive letter> <parent folder> [seconds of paced playback] [provider filter]
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, readdir, stat } from 'node:fs/promises';

const [label = 'run', letter = 'H', parent = 'HyperDrive-test-files', pacedSecondsArg = '120', only] = process.argv.slice(2);
const pacedSeconds = Number(pacedSecondsArg);
const vlcPath = await new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe').'(default)'"], (e, out) => r(out.trim())));

/** Duration (s) from the moov/mvhd box, reading only container metadata. */
async function durationSeconds(path) {
  const h = await open(path, 'r');
  try {
    const size = (await h.stat()).size;
    const head = Buffer.alloc(16);
    let off = 0;
    while (off + 8 <= size) {
      await h.read(head, 0, 16, off);
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      if (type === 'moov') {
        const box = Buffer.alloc(Math.min(len, 4096));
        await h.read(box, 0, box.length, off);
        const i = box.indexOf('mvhd', 0, 'latin1');
        const v = box[i + 4];
        const timescale = v === 1 ? box.readUInt32BE(i + 24) : box.readUInt32BE(i + 16);
        const duration = v === 1 ? Number(box.readBigUInt64BE(i + 28)) : box.readUInt32BE(i + 20);
        return duration / timescale;
      }
      if (len < 8) break;
      off += len;
    }
    return null;
  } finally {
    await h.close();
  }
}

/**
 * Real VLC playback (no audio/video devices, software decoding). Frame proof: VLC's scene filter
 * writes every 6th displayed frame as a PNG into a temp folder (deleted afterwards). Returns the time
 * to the first written frame and, while watching for `watch` more seconds, how many frames were
 * written and the longest gap between two of them (a gap well above 6 frame times = a real stall).
 * (Batch 10.5 fix: the log line "Received first picture" proved unreliable with hardware decoding
 * and headless output, reporting "none" for runs that were in fact decoding.)
 */
function vlcPlay(path, startTime, watch = 30, limit = 180) {
  return new Promise((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-vlc-'));
    const t0 = Date.now();
    const p = spawn(vlcPath, ['-I', 'dummy', '--aout=dummy', '--vout=dummy', '--avcodec-hw=none', '--video-filter=scene', '--scene-format=png', '--scene-ratio=6', `--scene-path=${dir}`, '--scene-prefix=f', '--no-video-title-show', `--start-time=${startTime}`, path, 'vlc://quit'], { windowsHide: true });
    let errors = 0;
    let first = null;
    let seen = 0;
    let last = null;
    let maxGap = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(poll);
      p.kill();
      setTimeout(() => rmSync(dir, { recursive: true, force: true }), 3000);
      resolve({ first, frames: seen, maxGap, errors });
    };
    const onData = (chunk) => {
      errors += (chunk.toString().match(/main input error|filesystem stream error|cannot open/g) ?? []).length;
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('exit', finish);
    const poll = setInterval(() => {
      const n = readdirSync(dir).filter((x) => x.endsWith('.png')).length;
      const now = Date.now();
      if (n > seen) {
        if (first === null) first = (now - t0) / 1000;
        else maxGap = Math.max(maxGap, (now - last) / 1000);
        seen = n;
        last = now;
      }
      if (first === null && now - t0 > limit * 1000) finish();
      if (first !== null && now - t0 > (first + watch) * 1000) {
        if (last) maxGap = Math.max(maxGap, (now - last) / 1000);
        finish();
      }
    }, 100);
  });
}

/** Paced sequential read at the video's bitrate; a stall = the buffer ran dry before data arrived. */
async function pacedPlayback(path, seconds) {
  const size = (await stat(path)).size;
  const duration = await durationSeconds(path);
  const bitrate = size / duration; // bytes per second of video
  const tick = 0.5;
  const piece = Math.ceil(bitrate * tick);
  const h = await open(path, 'r');
  const buf = Buffer.alloc(piece);
  let buffered = 0; // seconds of video in the buffer
  let stalls = 0;
  let stallSeconds = 0;
  let pos = 0;
  const t0 = Date.now();
  let last = t0;
  let startup = null;
  while ((Date.now() - t0) / 1000 < seconds && pos < size) {
    const r0 = Date.now();
    const { bytesRead } = await h.read(buf, 0, piece, pos);
    pos += bytesRead;
    const now = Date.now();
    const elapsed = (now - last) / 1000;
    last = now;
    if (startup === null) {
      startup = (now - t0) / 1000;
    } else {
      buffered -= elapsed; // playback consumed video while we waited
      if (buffered < 0) {
        stalls++;
        stallSeconds += -buffered;
        buffered = 0;
      }
    }
    buffered += bytesRead / bitrate;
    // Like a player: once 2 s ahead, wait until the buffer drains back to 2 s.
    if (buffered > 2) {
      await new Promise((r) => setTimeout(r, (buffered - 2) * 1000));
      buffered = 2;
      last = Date.now();
    }
    void r0;
  }
  await h.close();
  return { bitrateMiBs: bitrate / 1048576, duration, startup, stalls, stallSeconds, playedSeconds: (Date.now() - t0) / 1000 };
}

console.log(`== video-bench "${label}" ${new Date().toISOString()}`);
for (const account of (await readdir(`${letter}:\\`)).filter((n) => !only || n.startsWith(only)).sort()) {
  const provider = account.startsWith('Google') ? 'Google Drive' : 'Dropbox';
  const base = `${letter}:\\${account}\\${parent}\\HD-Stream`;
  // Paced playback first, on data nothing has read yet (cold).
  if (pacedSeconds > 0) {
    for (const f of ['bbb-index-at-start.m4v', 'final.mp4']) {
      const r = await pacedPlayback(`${base}\\${f}`, pacedSeconds);
      console.log(`${provider} ${f} paced playback (up to ${pacedSeconds} s) at ${r.bitrateMiBs.toFixed(2)} MiB/s: start-up ${r.startup?.toFixed(1)} s; stalls ${r.stalls} (${r.stallSeconds.toFixed(1)} s stalled) over ${r.playedSeconds.toFixed(0)} s`);
    }
  }
  for (const f of ['bbb-index-at-start.m4v', 'bbb-index-at-end.m4v', 'final.mp4']) {
    const path = `${base}\\${f}`;
    const dur = await durationSeconds(path).catch(() => null);
    const watch = Math.min(30, Math.max(5, Math.floor((dur ?? 60) / 2) - 2));
    const fmt = (r) => r.first === null ? 'no frame within 180 s' : `first frame ${r.first.toFixed(1)} s, then ${r.frames - 1} frames in ${watch} s, longest gap ${r.maxGap.toFixed(1)} s`;
    const start = await vlcPlay(path, 0, watch);
    const mid = dur ? await vlcPlay(path, Math.floor(dur / 2), watch) : { first: null, frames: 0, maxGap: 0, errors: 0 };
    console.log(`${provider} ${f}: duration ${dur?.toFixed(0) ?? '?'} s; VLC from start: ${fmt(start)}; after seek to middle: ${fmt(mid)}; VLC errors ${start.errors + mid.errors}`);
  }
}
