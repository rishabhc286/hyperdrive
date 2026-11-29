// SPDX-License-Identifier: GPL-3.0-only
// LIVE quick check (Batch 11): time to VLC's first REAL frame (scene-filter PNG, software decoding)
// for one test video on each provider through the mounted drive, from the start and after a seek.
// Only HyperDrive-test-files/HD-Stream is touched; records timings only.
//
//   node vfs/tests/live-first-frame.mjs [letter] [parent] [video] [seekSeconds]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [letter = 'H', parent = 'HyperDrive-test-files', video = 'bbb-index-at-start.m4v', seek = '298'] = process.argv.slice(2);
const vlc = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe').'(default)'"]).toString().trim();

function firstFrame(path, start, limitS = 120) {
  return new Promise((done) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-ff-'));
    const t0 = Date.now();
    const p = spawn(vlc, ['-I', 'dummy', '--aout=dummy', '--vout=dummy', '--avcodec-hw=none', '--video-filter=scene', '--scene-format=png',
      '--scene-ratio=6', `--scene-path=${dir}`, '--scene-prefix=f', '--no-video-title-show', `--start-time=${start}`, path, 'vlc://quit'], { windowsHide: true });
    let finished = false;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      p.kill();
      setTimeout(() => rmSync(dir, { recursive: true, force: true }), 2000);
      done(v);
    };
    const poll = setInterval(() => { if (readdirSync(dir).some((n) => n.endsWith('.png'))) finish((Date.now() - t0) / 1000); }, 100);
    p.on('exit', () => finish(null));
    setTimeout(() => finish(null), limitS * 1000);
  });
}

for (const account of readdirSync(`${letter}:\\`).sort()) {
  const path = `${letter}:\\${account}\\${parent}\\HD-Stream\\${video}`;
  const provider = account.startsWith('Dropbox') ? 'Dropbox' : account.startsWith('Google') ? 'Google Drive' : account;
  const start = await firstFrame(path, 0);
  const seeked = await firstFrame(path, Number(seek));
  console.log(`LIVE ${provider} ${video}: first frame from start ${start ?? 'none'} s, after seek to ${seek} s ${seeked ?? 'none'} s`);
}
