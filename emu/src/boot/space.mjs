// boot.mjs space: where new code or data can go in the main block, found by running the camera. A place is listed when
// all of these hold, each looked at rather than assumed:
//   - it is a run of 0x00 or 0xff bytes in the stock block (padding, or an unused table);
//   - the camera's loader copied it into RAM during this run (from the flash reads it made), so code there exists;
//   - it still holds those bytes at the end of the run (nothing wrote there);
//   - no 4-byte value anywhere in the block, at any alignment, points into it (its cached, uncached or bus address).
// Runs of 0xff come first: blank flash. A run of 0x00 can also be a table's zeros or a variable's place, read or written
// through a computed address, so take one of those only after looking at who uses the bytes around it.
// That is evidence, not proof: a pointer the firmware computes, or a use this run never reached, is not seen. EPM2Mod's
// map of the E-PM2 (docs/reference/code-space-map.md there) applies the same rules and has the same limit.
import { R, h8, A1, D1 } from './bootlab.mjs';

export function freeSpace({ e, base, stock, min = 64, go, print }) {
  const loads = [], rd = [...e.hooks.values()].find((h) => h.name === 'S-FLASHREAD0'), fn = rd.fn;
  rd.fn = (lab, pc) => { const dst = R[A1] >>> 0, n = R[D1] >>> 0; loads.push([((dst & 0x3FFFFFFF) | 0x40000000) >>> 0, n, e.labMs()]); return fn(lab, pc); };
  go();
  const n = stock.length, dv = new DataView(stock.buffer, stock.byteOffset, n);
  const lo = base & 0x3FFFFFFF, hi = lo + n, hit = new Uint8Array(n);
  for (let i = 0; i < n - 3; i++) { const v = dv.getUint32(i, true); if (v < 0x3E000000) continue; const p = v & 0x3FFFFFFF; if (p >= lo && p < hi) hit[p - lo] = 1; }
  const out = [];
  for (let i = 0; i < n;) {
    const v = stock[i]; if (v !== 0 && v !== 0xff) { i++; continue; }
    let j = i + 1; while (j < n && stock[j] === v) j++;
    // the first bytes may be the end of what is before them (a string's zero, a table's last word)
    let a = (i + 4 + 3) & ~3; const end = j & ~3;
    for (let k = a; k <= end; k++) if (k === end || hit[k]) { if (k - a >= min) out.push([a, k - a, v]); a = (k + 4) & ~3; }
    i = j;
  }
  const rows = [];
  for (const [o, len, v] of out) {
    const at = (base + o) >>> 0, ld = loads.find(([d, m]) => at >= d && at + len <= d + m), first = at + len <= 0x7E000000 ? null : ld;
    if (!first) continue;
    const now = e.rd(at, len); let ok = true; for (let k = 0; k < len; k++) if (now[k] !== v) { ok = false; break; }
    if (ok) rows.push([at, len, v, first[2]]);
  }
  rows.sort((a, b) => b[2] - a[2] || b[1] - a[1]);
  print(`${rows.length} places, ${rows.reduce((a, r) => a + r[1], 0)} bytes (a run of ${e.labMs().toFixed(0)} ms of lab time)\naddress      bytes  holds  loaded at`);
  for (const [at, len, v, ms] of rows) print(`${h8(at)} ${String(len).padStart(7)}  ${v.toString(16).padStart(2, '0')}     ${ms.toFixed(1)} ms`);
  return rows;
}
