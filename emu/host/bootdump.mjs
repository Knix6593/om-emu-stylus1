// The boot lab debugger's files (src/boot/debug.mjs, docs/boot-debug.md): the crash dump, the disassembler. Node-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO } from './blobs.mjs';
import { elfFile } from '../src/boot/debug.mjs';
import { h8 } from '../src/boot/bootlab.mjs';
import { writePng } from './boot.mjs';

// len bytes of the camera's memory as code, [{pc, len, text}], or null without tools/mn10300-objdump / OM_OBJDUMP
export function disasm(addr, bytes) {
  const tool = process.env.OM_OBJDUMP || path.join(REPO, 'tools/mn10300-objdump');
  if (!fs.existsSync(tool)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'om-emu-'));
  try {
    const f = path.join(dir, 'code.bin'); fs.writeFileSync(f, bytes);
    const out = execFileSync(tool, ['-D', '-b', 'binary', '-m', 'am33-2', '--insn-width=8', `--adjust-vma=0x${(addr >>> 0).toString(16)}`, f], { encoding: 'utf8', maxBuffer: 1 << 26 });
    return out.split('\n').map((l) => /^\s*([0-9a-f]+):\t([0-9a-f ]+)\t(.*)$/.exec(l)).filter(Boolean)
      .map((m) => ({ pc: parseInt(m[1], 16), len: m[2].trim().split(/\s+/).length, text: m[3].replace(/\s+/g, ' ').trim() }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// The code around pc, marked: from the start of its function (so that it decodes in step) when that is near
export function codeAt(dbg, pc, before = 8, after = 6) {
  const f = dbg.funcOf(pc), from = f !== null && pc - f < 0x2000 ? f : pc; let b;
  try { b = dbg.e.rd(from, pc - from + 8 * after + 8); } catch { return [`  ${h8(pc)}: not readable memory`]; }
  const d = disasm(from, b); if (!d) return [`  ${h8(pc)}: ${Buffer.from(dbg.e.rd(pc, 16)).toString('hex')}  (no disassembler: set OM_OBJDUMP)`];
  let i = d.findIndex((x) => x.pc === pc), l = d;
  if (i < 0) { l = disasm(pc, b.subarray(pc - from)); i = 0; }
  return l.slice(Math.max(0, i - before), i + after + 1).map((x) => `${x.pc === pc ? '=>' : '  '} ${h8(x.pc)}  ${withNames(dbg, x.text)}`);
}
export const withNames = (dbg, t) => t.replace(/\b(call|jmp) 0x([0-9a-f]{8})/, (m, op, a) => `${op} ${dbg.name(parseInt(a, 16))}`);
export const stackText = (bt) => bt.map((f, i) => `  #${String(i).padEnd(2)} ${h8(f.pc)}  ${f.name}${f.sure === 'yes' ? '' : `   (${f.sure})`}`).join('\n');

// Everything about a stop in one folder: crash.txt to read, crash.json for tools, memory.elf, screen.png, trace.txt
export function writeDump(dbg, crash, dir, { tasks = () => [], frame = null, about = [], trace = null } = {}) {
  const e = dbg.e; fs.mkdirSync(dir, { recursive: true });
  const cores = e.cpu1Started ? [0, 1] : [0], out = [], sec = (t, body) => out.push('', `== ${t} ==`, body || '  (none)');
  const trapped = crash.kind === 'trap' ? dbg.trapped : null;
  out.push(`${crash.title}`, `at ${dbg.name(crash.pc)} (${h8(crash.pc)}), CPU ${crash.core}, ${e.labMs().toFixed(3)} ms after power-on`, ...about);
  if (crash.detail) sec('What was reported', crash.detail.split('\n').map((l) => '  ' + l).join('\n'));
  const bt = {}, tl = {};
  for (const c of [crash.core, ...cores.filter((x) => x !== crash.core)]) {
    const own = trapped && c === crash.core; bt[c] = own ? trapped.stack : dbg.backtrace(c);
    sec(`CPU ${c}: code`, codeAt(dbg, bt[c][0].pc).join('\n'));
    sec(`CPU ${c}: call stack, innermost first`, stackText(bt[c]));
    sec(`CPU ${c}: registers`, own ? trapped.regs : dbg.regText(c));
    try { tl[c] = tasks(e, c); } catch { tl[c] = []; }
    const live = tl[c].filter((t) => t.state !== 'DMT');
    sec(`CPU ${c}: tasks (${live.length} started; RUN running, RDY ready, WAI waiting)`, live.filter((t) => t.state !== 'WAI').map((t) => `  ${t.id.toString(16).padStart(4)} ${t.state}  entry ${dbg.name(t.entry)}`).join('\n') + `\n  and ${live.filter((t) => t.state === 'WAI').length} waiting (crash.json lists them)`);
  }
  const sp = (crash.core ? dbg.regs(1) : dbg.regs(0))[8] >>> 0; let st = [];
  try { st = Array.from({ length: 48 }, (_, i) => e.r32((sp & ~3) + 4 * i)); } catch { /* a bad stack pointer */ }
  sec('Stack words', Array.from({ length: Math.ceil(st.length / 4) }, (_, i) => `  ${h8((sp & ~3) + 16 * i)}  ${st.slice(4 * i, 4 * i + 4).map(h8).join(' ')}`).join('\n'));
  sec('Firmware error log, last 12', e.errLog.slice(-12).map((l) => '  ' + l).join('\n'));
  sec('Debug console, last 40 lines', e.console.split('\n').filter((l) => l.trim() && !/TAG_NOT_EXIST/.test(l)).slice(-40).map((l) => '  ' + l).join('\n'));
  const segs = dbg.memory();
  sec('Memory in memory.elf', segs.map((s) => `  ${h8(s.base)}  ${String(s.bytes.length >> 10).padStart(7)} KiB  ${s.name.replace(/^om1\./, "")}`).join('\n'));
  if (trace) sec('Before the crash', `  trace.txt has the last ${trace.length} instructions; the end of it:\n` + trace.slice(-24).map((r) => traceLine(dbg, r)).join('\n'));
  fs.writeFileSync(path.join(dir, 'crash.txt'), out.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'crash.json'), JSON.stringify({ model: e.model, crash, lab_ms: e.labMs(), about, stacks: bt,
    registers: Object.fromEntries(cores.map((c) => [c, Array.from(dbg.regs(c).subarray(0, 14), (v) => v >>> 0)])), tasks: tl,
    errors: e.errLog, refused_mmio: e.denied, stand_ins: [...e.hooks.values()].filter((h) => h.count).map((h) => [h.name, h.count]), memory: segs.map((s) => ({ base: s.base, size: s.bytes.length, name: s.name })) }, null, 1));
  fs.writeFileSync(path.join(dir, 'memory.elf'), elfFile(segs, crash.pc));
  if (frame) writePng(path.join(dir, 'screen.png'), frame);
  if (trace) writeTrace(dbg, trace, path.join(dir, 'trace.txt'));
  return dir;
}
const traceLine = (dbg, r) => `  cpu${r.core} ${h8(r.pc)} ${dbg.name(r.pc).padEnd(30)} d0=${r.regs[0].toString(16)} d1=${r.regs[1].toString(16)} a0=${r.regs[4].toString(16)} a1=${r.regs[5].toString(16)} sp=${r.regs[8].toString(16)}`;
export function writeTrace(dbg, trace, file) { fs.writeFileSync(file, trace.map((r) => traceLine(dbg, r)).join('\n') + '\n'); }
