// Mods for the boot lab: byte patches to a .BIN's blocks, put into copies of them in memory before the camera boots
// (bin/boot.mjs --patch FILE). The camera's own loader then copies the patched flash into RAM, so a patch in a part of
// the firmware nothing loads does nothing here, as on the camera (H-FAITHFULLOAD). Two kinds of file:
//   an EPM2Mod spec (github.com/cfu288/EPM2Mod, cli/src/epm2mod/spec.py), which bin/mkmod.mjs also writes:
//     {"name", "base_sha256", "ops": [{"type": "bytes", "block": 0, "offset": "0x2CCEC0", "expect": hex, "new": hex},
//                                     {"type": "utf16-replace-all", "block": 1, "old": text, "new": text, "count": 16}]}
//     block is the container's block number, offset the position in its unscrambled body
//   any file src/fw/patch.mjs reads (om-emu's own overlays), its main-block patches
// Mods go on in the order given, each checked against what the ones before it left (as EPM2Mod's builds stack theirs).
// A patch whose old bytes are not there is refused, and nothing is then applied at all. base_sha256, when given, must be the .BIN's. Keys that start with _ are notes.
import { PatchRefused, readPatchText } from '../fw/patch.mjs';
import { hexBytes } from '../util/bytes.mjs';

export { PatchRefused };
const h = (v) => '0x' + v.toString(16);
const u16 = (s) => { const b = new Uint8Array(2 * s.length); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[2 * i] = c & 255; b[2 * i + 1] = c >> 8; } return b; };
const int = (v, what) => { const n = typeof v === 'number' ? v : /^(0x[0-9a-f]+|\d+)$/i.test(String(v)) ? Number(v) : NaN; if (!Number.isSafeInteger(n) || n < 0) throw new PatchRefused(`${what}: ${JSON.stringify(v)} is not a whole number`); return n; };
const bytes = (v, what) => { if (typeof v !== 'string' || !/^([0-9a-f]{2})+$/i.test(v)) throw new PatchRefused(`${what} is not hex bytes`); return hexBytes(v); };

// files: [{name, text}]; blocks: the .BIN's (host/boot.mjs readBin: {data}), by container block number; sha256: the
// .BIN's. Returns {blocks (patched ones new copies), changes: [{file, block, offset, len}], mods: [{file, name, ops, bytes}]}
export function applyMods(files, blocks, { sha256 = null } = {}) {
  const out = blocks.map((b) => b), copied = new Set(), changes = [], mods = [];
  const put = (file, k, off, old, neu, what) => {
    if (!blocks[k]) throw new PatchRefused(`${what}: the .BIN has no block ${k} (0..${blocks.length - 1})`);
    const d = out[k].data;
    if (old.length !== neu.length) throw new PatchRefused(`${what}: ${old.length} old bytes, ${neu.length} new ones`);
    if (off + old.length > d.length) throw new PatchRefused(`${what}: ${h(off)} is past the end of block ${k}`);
    for (let i = 0; i < old.length; i++) if (d[off + i] !== old[i]) {
      const c = changes.find((x) => x.block === k && off + i >= x.offset && off + i < x.offset + x.len);
      throw new PatchRefused(`${what}: block ${k} at ${h(off + i)} holds ${d[off + i].toString(16).padStart(2, '0')}, the mod expects ${old[i].toString(16).padStart(2, '0')} (${c ? `${c.file} changed it first` : 'made for another firmware?'})`);
    }
    if (!copied.has(k)) { out[k] = { ...out[k], data: d.slice() }; copied.add(k); }
    out[k].data.set(neu, off); changes.push({ file, block: k, offset: off, len: old.length });
  };
  for (const { name: file, text } of files) {
    let doc; try { doc = JSON.parse(text); } catch (x) { throw new PatchRefused(`${file}: not JSON (${x.message})`); }
    const n0 = changes.length;
    if (doc && Array.isArray(doc.ops)) {
      if (doc.base_sha256 && sha256 && doc.base_sha256 !== sha256) throw new PatchRefused(`${file}: made for a firmware file with sha256 ${doc.base_sha256.slice(0, 16)}..., this one is ${sha256.slice(0, 16)}...`);
      doc.ops.forEach((op, i) => {
        const what = `${file} op ${i}`, k = int(op.block, `${what} block`);
        if (op.type === 'bytes') put(file, k, int(op.offset, `${what} offset`), bytes(op.expect, `${what} expect`), bytes(op.new, `${what} new`), what);
        else if (op.type === 'utf16-replace-all') {
          const old = u16(String(op.old)), neu = u16(String(op.new)), d = out[k]?.data; if (!d || !old.length) throw new PatchRefused(`${what}: no block ${k}, or no old text`);
          const at = []; for (let o = 0; o + old.length <= d.length; o += 2) { if (d[o] === old[0] && old.every((v, j) => d[o + j] === v)) { at.push(o); o += old.length - 2; } }
          if (!at.length || (op.count !== undefined && op.count !== at.length)) throw new PatchRefused(`${what}: "${op.old}" is there ${at.length} times, expected ${op.count ?? 'some'}`);
          for (const o of at) put(file, k, o, old, neu, what);
        } else throw new PatchRefused(`${what}: type ${JSON.stringify(op.type)}: bytes or utf16-replace-all`);
      });
    } else {
      for (const p of readPatchText(text, file)) {
        if (p.block !== 'main' && p.block !== 0 && !/^blk00000000/i.test(String(p.block))) throw new PatchRefused(`${file} patch ${p.n}: block ${p.block}: only the main block here (use an "ops" spec for others)`);
        if (p.old === null) throw new PatchRefused(`${file}: a ${p.anchor.format} release patch: not for this body`);
        put(file, 0, p.offset, p.old, p.new, `${file} patch ${p.n}`);
      }
    }
    const mine = changes.slice(n0); mods.push({ file, name: doc.name ?? null, symbols: doc._symbols && typeof doc._symbols === 'object' ? Object.entries(doc._symbols).map(([n, a]) => [Number(a), n]).filter(([a]) => Number.isFinite(a)) : [], ops: mine.length, bytes: mine.reduce((a, c) => a + c.len, 0) });
  }
  return { blocks: out, changes, mods };
}
