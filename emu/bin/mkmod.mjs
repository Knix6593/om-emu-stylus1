#!/usr/bin/env node
// Builds a mod from assembly: MN103 source placed at addresses of a body's firmware, as a patch spec in EPM2Mod's form
// (src/boot/mods.mjs), for boot.mjs --patch (docs/boot-debug.md).
//   node emu/bin/mkmod.mjs SOURCE.s --out MOD.json --bin FILE [--model E111] [--name NAME] [--as FILE] [--ld FILE]
// The source is GNU as's MN103 syntax. Lines that start with #@ place it:
//   #@ name TEXT                 the mod's name
//   #@ sym NAME = 0xADDRESS      a function or variable of the firmware
//   #@ at 0xADDRESS size N       what follows goes there; more than N bytes is an error
//   #@ replace 0xADDRESS size N  the same, and what it leaves of the N bytes is filled with nop (0xcb)
// Labels are shared between the places, so a `jmp` put over a function can lead to code in free space (boot.mjs space).
// The assembler and linker: --as and --ld, or $OM_AS and $OM_LD (binutils configured with --target=mn10300-elf).
// The .BIN is only read: its bytes at each place become the spec's "expect". Exit status: 0 written, 1 not, 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs, UsageError } from '../checks/lib/args.mjs';
import { readBin } from '../host/boot.mjs';
import { MODELS } from '../src/fw/models.mjs';

const PROG = 'mkmod.mjs', die = (code, m) => { process.stderr.write(`${PROG}: ${m}\n`); process.exit(code); };
let o;
try {
  o = parseArgs(PROG, process.argv.slice(2), [{ name: 'source', positional: true }, { opt: '--out', type: 'path', required: true }, { opt: '--bin', type: 'path', required: true },
    { opt: '--model', type: 'str', default: process.env.OM_EMU_MODEL ?? 'E111' }, { opt: '--name', type: 'str' }, { opt: '--as', type: 'path' }, { opt: '--ld', type: 'path' }]);
} catch (e) { if (!(e instanceof UsageError)) throw e; die(2, `${e.message}\n${e.usage ?? ''}`); }
const as = o.as ?? process.env.OM_AS, ld = o.ld ?? process.env.OM_LD;
for (const [n, f] of [['assembler (--as or $OM_AS)', as], ['linker (--ld or $OM_LD)', ld]]) if (!f || !fs.existsSync(f)) die(2, `no ${n}: build binutils with --target=mn10300-elf`);
const info = MODELS[o.model]; if (!info) die(2, `no model ${o.model}`);
const fw = readBin(o.bin, o.model), base = info.image_base, hx = (v) => `0x${(v >>> 0).toString(16).toUpperCase()}`;

const places = [], syms = []; let name = o.name ?? null;
const text = fs.readFileSync(o.source, 'utf8').split('\n').map((line, i) => {
  const m = /^\s*#@\s*(\w+)\s+(.*?)\s*$/.exec(line); if (!m) return line;
  const bad = (w) => die(1, `${o.source}:${i + 1}: ${w}`);
  if (m[1] === 'name') { name ??= m[2]; return ''; }
  if (m[1] === 'sym') { const s = /^(\w+)\s*=\s*(0x[0-9a-f]+)$/i.exec(m[2]); if (!s) bad('#@ sym NAME = 0xADDRESS'); syms.push([s[1], Number(s[2])]); return ''; }
  if (m[1] !== 'at' && m[1] !== 'replace') bad(`#@ ${m[1]}: name, sym, at or replace`);
  const p = /^(0x[0-9a-f]+)\s+size\s+(0x[0-9a-f]+|\d+)$/i.exec(m[2]); if (!p) bad(`#@ ${m[1]} 0xADDRESS size N`);
  const at = Number(p[1]), size = Number(p[2]);
  if (at < base || at + size > base + fw.rom.length) bad(`${hx(at)}+${size} is outside the main block (${hx(base)}..${hx(base + fw.rom.length)})`);
  for (const q of places) if (at < q.at + q.size && q.at < at + size) bad(`overlaps the place at ${hx(q.at)}`);
  places.push({ at, size, fill: m[1] === 'replace' });
  return `.section .place${places.length - 1},"ax",@progbits`;
}).join('\n');
if (!places.length) die(1, `${o.source}: no #@ at or #@ replace line`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkmod-')), f = (n) => path.join(dir, n);
let elf;
try {
  fs.writeFileSync(f('a.s'), `.am33_2; ${text}\n`);           // the CPU's instruction set; on line 1, so that errors name the source's lines
  fs.writeFileSync(f('a.ld'), `${syms.map(([n, a]) => `${n} = ${hx(a)};`).join('\n')}\nSECTIONS {\n${places.map((p, i) => `  .place${i} ${hx(p.at)} : { *(.place${i}) }`).join('\n')}\n  /DISCARD/ : { *(.text) *(.data) *(.bss) *(.comment) }\n}\n`);
  execFileSync(as, ['-o', f('a.o'), f('a.s')], { stdio: ['ignore', 'ignore', 'pipe'] });
  execFileSync(ld, ['--no-warn-rwx-segments', '--no-relax', '-T', f('a.ld'), '-e', '0', '-o', f('a.elf'), f('a.o')], { stdio: ['ignore', 'ignore', 'pipe'] });
  elf = fs.readFileSync(f('a.elf'));
} catch (e) { die(1, `${o.source} does not build:\n${String(e.stderr ?? e.message).replaceAll(f('a.s'), o.source).replaceAll(f('a.o'), o.source)}`); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
const shoff = elf.readUInt32LE(32), shn = elf.readUInt16LE(48), sh = (i, k) => elf.readUInt32LE(shoff + 40 * i + 4 * k), stro = sh(elf.readUInt16LE(50), 4);
const ops = [], symbols = {};
const zstr = (a) => elf.toString('latin1', a, elf.indexOf(0, a));
for (let i = 0; i < shn; i++) {
  const m = /^\.place(\d+)$/.exec(zstr(stro + sh(i, 0)));
  if (m) places[m[1]].bytes = elf.subarray(sh(i, 4), sh(i, 4) + sh(i, 5));
  if (sh(i, 1) === 2) for (let a = sh(i, 4), end = a + sh(i, 5); a < end; a += 16) { const n = zstr(sh(sh(i, 6), 4) + elf.readUInt32LE(a)), v = elf.readUInt32LE(a + 4); if (n && !n.startsWith('.') && !syms.some((s) => s[0] === n) && places.some((p) => v >= p.at && v < p.at + p.size)) symbols[n] = hx(v); }
}
for (const p of places) {
  const b = p.bytes ?? Buffer.alloc(0); if (b.length > p.size) die(1, `the code for ${hx(p.at)} has ${b.length} bytes, more than its size ${p.size}`);
  for (const [n, v] of syms) if (v >= p.at && v < p.at + b.length) die(1, `#@ sym ${n} = ${hx(v)} lies inside the code placed at ${hx(p.at)} (${b.length} bytes)`);
  if (!b.length && !p.fill) die(1, `nothing is placed at ${hx(p.at)}`);
  const neu = p.fill ? Buffer.concat([b, Buffer.alloc(p.size - b.length, 0xCB)]) : b, off = p.at - base;
  ops.push({ type: 'bytes', block: fw.blocks.findIndex((x) => x.data === fw.rom), offset: hx(off), expect: Buffer.from(fw.rom.subarray(off, off + neu.length)).toString('hex'), new: neu.toString('hex'), _addr: hx(p.at) });
  console.log(`${hx(p.at)}: ${b.length} of ${p.size} bytes`);
}
fs.writeFileSync(o.out, JSON.stringify({ name: name ?? path.basename(o.source, '.s'), base: path.basename(o.bin), base_sha256: createHash('sha256').update(fs.readFileSync(o.bin)).digest('hex'), _symbols: symbols, ops }, null, 1) + '\n');
console.log(`${o.out}: ${ops.length} changes`);
