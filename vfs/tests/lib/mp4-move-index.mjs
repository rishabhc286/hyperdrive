// SPDX-License-Identifier: GPL-3.0-only
// Test-media tool: rewrites a fast-start MP4 ([ftyp][moov][...][mdat]) as an index-at-the-end MP4
// ([ftyp][mdat][moov]) by moving the moov atom and shifting every chunk offset (stco/co64) by the
// distance the media data moved. No re-encoding. Used to compare player start-up on the drive.
//
//   node vfs/tests/lib/mp4-move-index.mjs <in.mp4> <out.mp4>
import { readFileSync, writeFileSync } from 'node:fs';
import { topLevelAtoms } from './mp4-atoms.mjs';

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'mvex']);

function shiftOffsets(buf, start, end, delta) {
  let off = start;
  let shifted = 0;
  while (off + 8 <= end) {
    let len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let header = 8;
    if (len === 1) {
      len = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    }
    if (len < 8 || off + len > end) throw new Error(`bad atom ${type} at ${off}`);
    if (CONTAINERS.has(type)) {
      shifted += shiftOffsets(buf, off + header, off + len, delta);
    } else if (type === 'stco') {
      const count = buf.readUInt32BE(off + header + 4);
      for (let i = 0; i < count; i++) {
        const p = off + header + 8 + i * 4;
        const v = buf.readUInt32BE(p) + delta;
        if (v < 0 || v > 0xffffffff) throw new Error('stco offset out of range');
        buf.writeUInt32BE(v, p);
      }
      shifted += count;
    } else if (type === 'co64') {
      const count = buf.readUInt32BE(off + header + 4);
      for (let i = 0; i < count; i++) {
        const p = off + header + 8 + i * 8;
        buf.writeBigUInt64BE(buf.readBigUInt64BE(p) + BigInt(delta), p);
      }
      shifted += count;
    }
    off += len;
  }
  return shifted;
}

const [input, output] = process.argv.slice(2);
const { atoms } = topLevelAtoms(input);
const data = readFileSync(input);
const ftyp = atoms.find((a) => a.type === 'ftyp');
const moov = atoms.find((a) => a.type === 'moov');
const mdat = atoms.find((a) => a.type === 'mdat');
if (!ftyp || !moov || !mdat || moov.offset > mdat.offset) throw new Error('expected a fast-start file: ftyp, moov, then mdat');
const newMdatStart = ftyp.size;
const delta = newMdatStart - mdat.offset;
const moovBuf = Buffer.from(data.subarray(moov.offset, moov.offset + moov.size));
const entries = shiftOffsets(moovBuf, 8, moovBuf.length, delta);
const out = Buffer.concat([data.subarray(ftyp.offset, ftyp.offset + ftyp.size), data.subarray(mdat.offset, mdat.offset + mdat.size), moovBuf]);
writeFileSync(output, out);
console.log(`wrote ${output}: ${out.length} bytes, ${entries} chunk offsets shifted by ${delta}`);
