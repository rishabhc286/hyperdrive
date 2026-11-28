// SPDX-License-Identifier: GPL-3.0-only
// Prints an MP4/M4V file's top-level atoms (type, offset, size) without reading the media data:
// shows whether the index ("moov") is at the start (fast start) or at the end of the file.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';

export function topLevelAtoms(path) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const atoms = [];
    const head = Buffer.alloc(16);
    let off = 0;
    while (off + 8 <= size && atoms.length < 64) {
      readSync(fd, head, 0, 16, off);
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      if (len === 0) len = size - off;
      if (len < 8) break;
      atoms.push({ type, offset: off, size: len });
      off += len;
    }
    return { size, atoms };
  } finally {
    closeSync(fd);
  }
}

if (process.argv[2]) {
  const { size, atoms } = topLevelAtoms(process.argv[2]);
  const moov = atoms.find((a) => a.type === 'moov');
  console.log(`${atoms.map((a) => `${a.type}@${a.offset}(${a.size})`).join(' ')}`);
  console.log(moov ? `moov at ${((moov.offset / size) * 100).toFixed(1)}% of the file (${moov.offset < size / 2 ? 'start: fast start' : 'end'})` : 'no moov');
}
