// Fails a render whose text leaves the safe margin.
//
// Every size in the composition comes from fit.mjs, and the arithmetic said a five-bullet scene was
// 874px tall while the rendered block was ~1280px, so the heading was clipped off the top of a
// delivered one-minute video (row e28aea86, 2026-12-08). Arithmetic that agrees with itself is not
// evidence; this reads the rendered pixels and refuses to let a clipped frame ship again.
//
// node guard-frames.mjs out.mp4 -> exit 0 clean, exit 6 with the offending frames listed.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import {execFileSync} from 'node:child_process';

const file = process.argv[2] || 'out.mp4';
const SCALE = {w: 480, h: 270};
const MARGIN_PX = Number(process.env.GUARD_MARGIN_PX || 20); // at SCALE, so 80px in a 1080p frame
const BRIGHT = Number(process.env.GUARD_BRIGHT || 170);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
let bad = [];
try {
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=2,scale=${SCALE.w}:${SCALE.h}`,
    '-pix_fmt', 'gray', path.join(dir, 'f%04d.pgm')]);
  const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.pgm')).sort();
  if (!frames.length) { console.error('guard: no frames read from ' + file); process.exit(6); }
  for (const name of frames) {
    const buf = fs.readFileSync(path.join(dir, name));
    // PGM header: P5 <w> <h> <max>\n, then one byte per pixel.
    let p = 0, fields = 0, head = '';
    while (fields < 4 && p < buf.length) {
      const c = String.fromCharCode(buf[p++]);
      if (c === '\n' || c === ' ' || c === '\t') { if (head.trim()) { fields++; if (fields === 4) break; } head = ''; }
      else head += c;
    }
    const data = buf.subarray(p);
    let hit = null;
    for (let y = 0; y < SCALE.h && !hit; y++) {
      for (let x = 0; x < SCALE.w; x++) {
        if (data[y * SCALE.w + x] < BRIGHT) continue;
        const edge = Math.min(x, SCALE.w - 1 - x, y, SCALE.h - 1 - y);
        if (edge < MARGIN_PX) { hit = {x, y, edge}; break; }
      }
    }
    if (hit) bad.push(`${name} (${((frames.indexOf(name)) / 2).toFixed(1)}s) text ${hit.edge}px from an edge`);
  }
} finally {
  fs.rmSync(dir, {recursive: true, force: true});
}
if (bad.length) {
  console.error(`::error::text leaves the safe margin in ${bad.length} of ${bad.length} sampled frames`);
  for (const b of bad.slice(0, 10)) console.error('  ' + b);
  process.exit(6);
}
console.log(`guard: every sampled frame keeps text at least ${MARGIN_PX}px (scaled) inside the frame`);
