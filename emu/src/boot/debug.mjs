// A debugger and crash reporter for the boot lab (src/boot/bootlab.mjs): a booted camera stopped, looked at, stepped and
// called into, on both cores, and written out when it stops by itself (docs/boot-debug.md). Works on every body the
// boot lab boots. Pure: files, the disassembler and the picture are the host's (host/bootdump.mjs, bin/boot.mjs).
//
// What counts as a crash (crashOf):
//   fault     core 0 did something the CPU cannot do (an unknown instruction, an address nothing answers, ...): the run
//             ends at that instruction, before the firmware's own trap handler would see it
//   cpu1      the same on the second core, which src/core/cores.mjs parks; a plain run goes on without it, a watched
//             one (watchCrashes) stops
//   trap      the firmware reported a fatal error on its debug console (TRAPS: "[SYS WANA]", its word for a trap)
//   hang      core 0 has not been idle for hangMs of lab time (off unless asked for: some long work is real)
// Everything here reads the camera through debugger accesses, which change nothing in it.
import { R, S, PC, SP, PSW, MDR, h8 } from './bootlab.mjs';
import * as mem from '../core/mem.mjs';

export const FAULTS = { 1: 'an instruction the CPU does not have (or not a valid form of one)', 2: 'an address nothing answers (bus error)',
  3: 'a misaligned access (a halfword at an odd address, or a word not at a multiple of 4)', 4: 'a register list that is not valid',
  5: 'a break instruction (0xff: often blank flash run as code)', 6: 'a result the CPU leaves undefined was used (a divide by 0, a reserved bit, an undefined flag)', 7: 'the instruction limit' };
export const TRAPS = /\[SYS WANA\]|Stack OverFlow|!!!!assert!!!!|Infinite Loop of null transitions/;
const REG = ['d0', 'd1', 'd2', 'd3', 'a0', 'a1', 'a2', 'a3', 'sp', 'pc', 'psw', 'mdr', 'lir', 'lar'];
const hex = (v) => (v >>> 0).toString(16).toUpperCase();
const s16 = (lo, hi) => ((lo | hi << 8) << 16) >> 16;

// Names for addresses, from a text file: IDA's .map ("0001:0000ABCD  name", with its segment start from the file's own
// table), "ADDRESS NAME" lines (hex, 0x or not), or an EPM2Mod-style JSON object {name: address}
export function readSymbols(text) {
  const out = new Map(), put = (a, n) => { if (Number.isFinite(a) && n) out.set(a >>> 0, n); };
  if (/^\s*\{/.test(text)) { for (const [n, a] of Object.entries(JSON.parse(text))) put(typeof a === 'number' ? a : parseInt(a, 16), n); return out; }
  const segs = new Map();
  for (const line of text.split(/\r?\n/)) {
    let m = /^\s*([0-9a-f]{4}):([0-9a-f]{8,16})\s+([0-9a-f]+)H\s/i.exec(line);          // a map's segment row
    if (m) { if (!segs.has(m[1])) segs.set(m[1], parseInt(m[2], 16)); continue; }
    m = /^\s*([0-9a-f]{4}):([0-9a-f]{8,16})\s+(\S+)\s*$/i.exec(line);
    // IDA writes offsets from the segment's base (0 for a flat database), so the offset is the address there
    if (m) { put(parseInt(m[2], 16), m[3]); continue; }
    m = /^\s*(?:0x)?([0-9a-f]{6,8})[\s,;=]+(\S+)/i.exec(line);
    if (m) put(parseInt(m[1], 16), m[2]);
  }
  return out;
}

export class BootDebug {
  constructor(e, { base, symbols = null } = {}) {
    this.e = e; this.base = base >>> 0; this.end = (base + e.rom.length) >>> 0;
    this.symbols = symbols ?? new Map(); this.points = new Map(); this.nextId = 1; this.watches = [];
    this.trapped = null; this.ring = null; this.last = null;
  }
  // ---- the code's layout: every address a call instruction names whose bytes before it end a function
  _index() {
    if (this.funcs) return;
    const b = this.e.rom, n = b.length, seen = new Map();
    const dv = new DataView(b.buffer, b.byteOffset, n);
    for (let i = 0; i < n - 7; i++) {
      let t, k;
      if (b[i] === 0xCD) { t = i + dv.getInt16(i + 1, true); k = i + 3; } else if (b[i] === 0xDD) { t = i + dv.getInt32(i + 1, true); k = i + 5; } else continue;
      if (t < 8 || t >= n || b[k] & 0x07) continue;                     // the register list has only its top five bits
      const p = t - 1;
      const ends = b[p] === 0xCB || b[p - 2] === 0xDF || b[p - 2] === 0xDE || (b[p - 1] === 0xF0 && (b[p] === 0xFC || b[p] === 0xFD)) || b[p - 2] === 0xCC || b[p - 4] === 0xDC || b[p - 1] === 0xCA;
      if (!ends) continue;
      const key = `${b[k]},${b[k + 1]}`, s = seen.get(t); if (s) s.set(key, (s.get(key) || 0) + 1); else seen.set(t, new Map([[key, 1]]));
    }
    this.calls = seen; this.funcs = Uint32Array.from([...new Set([...seen.keys(), ...[...this.symbols.keys()].map((a) => a - this.base).filter((o) => o >= 0 && o < n)])]).sort();
  }
  // the function pc is in, as calls show it; pointers: also those only a pointer leads to (tasks, callbacks), good for a
  // name but not for the stack, where a wrong one would hide a caller
  funcOf(pc, pointers = false) {
    this._index();
    if (pointers && !this.heads) {
      const b = this.e.rom, n = b.length, dv = new DataView(b.buffer, b.byteOffset, n), set = new Set(this.funcs);
      for (let i = 0; i < n - 3; i++) {
        const t = dv.getUint32(i, true) - this.base; if (t < 8 || t >= n || set.has(t)) continue;
        if (b[t - 1] === 0xCB || b[t - 3] === 0xDF || b[t - 3] === 0xDE || (b[t - 2] === 0xF0 && (b[t - 1] === 0xFC || b[t - 1] === 0xFD))) set.add(t);
      }
      this.heads = Uint32Array.from(set).sort();
    }
    const l = pointers ? this.heads : this.funcs, o = (pc >>> 0) - this.base; if (o < 0 || o >= this.e.rom.length) return null;
    let lo = 0, hi = l.length; while (lo < hi) { const m = (lo + hi) >> 1; if (l[m] <= o) lo = m + 1; else hi = m; }
    return lo ? (this.base + l[lo - 1]) >>> 0 : null;
  }
  // a name as IDA would show it: the user's, else sub_XXXXXXXX, with the offset into it
  name(pc) {
    pc >>>= 0;
    if (this.symbols.has(pc)) return this.symbols.get(pc);
    const f = this.funcOf(pc, true); if (f === null) return `0x${hex(pc)}`;
    return `${this.symbols.get(f) ?? 'sub_' + hex(f)}${pc === f ? '' : '+0x' + (pc - f).toString(16)}`;
  }
  // an address from text: hex (0x or not), a symbol, sub_XXXXXXXX, a register, each with an optional +N / -N
  addr(text, core = 0) {
    const m = /^([^+-]+)([+-](?:0x[0-9a-f]+|\d+))?$/i.exec(text.trim()); if (!m) throw new Error(`"${text}" is not an address`);
    const off = m[2] ? (m[2][0] === '-' ? -1 : 1) * Number(m[2].slice(1)) : 0, t = m[1];
    const k = REG.indexOf(t.toLowerCase()); if (k >= 0) return (this.regs(core)[k] + off) >>> 0;
    for (const [a, n] of this.symbols) if (n === t) return (a + off) >>> 0;
    const h = /^(?:0x|sub_|loc_)?([0-9a-f]{1,8})$/i.exec(t); if (!h) throw new Error(`"${text}": no such name or address`);
    return (parseInt(h[1], 16) + off) >>> 0;
  }
  // ---- registers and stack
  regs(core = 0) { return core ? this.e.m.cores.regs() : R; }
  regText(core = 0) { const r = this.regs(core); return [0, 4, 8].map((k) => REG.slice(k, k + 4 + (k === 8 ? 2 : 0)).map((n, i) => `${n.padStart(3)} ${h8(k + i === 10 ? r[k + i] & 0xffff : r[k + i])}`).join('  ')).join('\n'); }
  // the call instruction that ends at ra: {target (null: through a register), regs, frame}, or null when none does
  callBefore(ra) {
    let b; try { b = this.e.rd(ra - 7, 7); } catch { return null; }
    if (ra < this.base || ra >= this.end) return null;
    if (b[2] === 0xCD && !(b[5] & 7)) return { target: (ra - 5 + s16(b[3], b[4])) >>> 0, regs: b[5], frame: b[6], at: ra - 5 };
    if (b[0] === 0xDD && !(b[5] & 7)) return { target: (ra - 7 + (b[1] | b[2] << 8 | b[3] << 16 | b[4] << 24)) >>> 0, regs: b[5], frame: b[6], at: ra - 7 };
    if (b[1] === 0xFC && b[2] === 0xFF) return { target: (ra - 6 + (b[3] | b[4] << 8 | b[5] << 16 | b[6] << 24)) >>> 0, regs: 0, frame: 0, at: ra - 6 };
    if (b[3] === 0xFA && b[4] === 0xFF) return { target: (ra - 4 + s16(b[5], b[6])) >>> 0, regs: 0, frame: 0, at: ra - 4 };
    if (b[5] === 0xF0 && (b[6] & 0xFC) === 0xF0) return { target: null, regs: 0, frame: 0, at: ra - 2 };
    return null;
  }
  // Who called whom. The CPU has no frame pointer, so this looks up the stack for return addresses and keeps those whose
  // call instruction leads to the function above: sure 'yes'. A call through a register does not say where it leads:
  // sure 'likely'. Otherwise the first return address found: 'guess'
  backtrace(core = 0, { pc, sp, max = 32, reach = 0x1000 } = {}) {
    const r = this.regs(core); pc = (pc ?? r[PC]) >>> 0; sp = (sp ?? r[SP]) >>> 0;
    const out = [{ pc, sp, name: this.name(pc), sure: 'yes' }];
    const mdr = r[MDR] >>> 0, f0 = this.funcOf(pc);
    while (out.length < max) {
      const f = this.funcOf(out.at(-1).pc); let likely = null, guess = null, hit = null;
      for (let a = (sp + 3) & ~3, end = a + reach; a < end; a += 4) {
        let ra; try { ra = this.e.r32(a); } catch { break; }
        const c = this.callBefore(ra); if (!c) continue;
        if (c.target !== null && f !== null && c.target === f) { hit = { a, ra, c, sure: 'yes' }; break; }
        if (c.target === null) likely ??= { a, ra, c, sure: 'likely' }; else guess ??= { a, ra, c, sure: 'guess' };
      }
      // the pc of a fault through a bad pointer is in no function: MDR still holds who jumped there
      if (!hit && f0 === null && out.length === 1 && this.callBefore(mdr)) hit = { a: sp - 4, ra: mdr, c: this.callBefore(mdr), sure: 'likely' };
      hit ??= likely ?? (out.length === 1 ? guess : null); if (!hit) break;
      // a task's stack ends at the kernel's task starter; what is past it belongs to others
      if (hit.sure === 'likely' && out.at(-1).ret === hit.ra) break;
      out.push({ pc: hit.c.at, ret: hit.ra, sp: hit.a, name: this.name(hit.c.at), sure: hit.sure });
      sp = hit.a + 4;
    }
    return out;
  }
  // ---- breakpoints and watchpoints
  // opts: temp (gone after its first stop), core (0 or 1: only there), when (() => bool), skip (arrivals to let pass)
  breakAt(pc, opts = {}) {
    const id = opts.temp ? 0 : this.nextId++; pc >>>= 0;
    const list = this.points.get(pc) ?? []; list.push({ id, hits: 0, ...opts }); this.points.set(pc, list);
    this.e.bps.set(pc, (core) => {
      let stop = false;
      for (const p of [...(this.points.get(pc) ?? [])]) {
        if ((p.core !== undefined && p.core !== core) || (p.when && !p.when(core))) continue;
        if (++p.hits <= (p.skip ?? 0)) continue;
        stop = true; if (p.temp) this._drop(pc, p);
      }
      return stop;
    });
    this.e.bpDirty = true;
    return id;
  }
  _drop(pc, p) { const l = this.points.get(pc).filter((x) => x !== p); if (l.length) this.points.set(pc, l); else { this.points.delete(pc); this.e.bps.delete(pc); this.e.bpDirty = true; } }
  _dropTemps() { for (const [pc, l] of [...this.points]) for (const p of l) if (p.temp) this._drop(pc, p); }
  watchAt(lo, len, kind = 'w') { const id = this.nextId++; this.watches.push({ id, lo: lo >>> 0, hi: (lo >>> 0) + len, kind: { r: 1, w: 2, rw: 3 }[kind], stop: true }); this.e.m.setWatchpoints(this.watches); return id; }
  remove(id) {
    for (const [pc, l] of [...this.points]) for (const p of l) if (p.id === id) { this._drop(pc, p); return true; }
    const n = this.watches.length; this.watches = this.watches.filter((w) => w.id !== id);
    if (this.watches.length === n) return false;
    this.e.m.setWatchpoints(this.watches); return true;
  }
  listPoints() {
    return [...[...this.points].flatMap(([pc, l]) => l.map((p) => ({ id: p.id, at: pc, name: this.name(pc), hits: p.hits }))),
      ...this.watches.map((w) => ({ id: w.id, watch: `${h8(w.lo)}+${w.hi - w.lo}`, kind: ['', 'r', 'w', 'rw'][w.kind] }))];
  }
  // ---- running
  // Stop runs at a crash too (the module's head): traps read off the console as it is printed, the second core's park,
  // and with hangMs a core 0 that is never idle. A plain run is not changed by it until something goes wrong
  watchCrashes({ hangMs = null } = {}) {
    const e = this.e, con = [...e.hooks.values()].find((h) => h.name === 'S-CONSOLE');
    if (con && !this.conWrapped) {
      this.conWrapped = true; const fn = con.fn;
      con.fn = (lab, pc) => {
        const act = fn(lab, pc);
        if (!this.trapped && e.console.endsWith('\n')) {
          const line = e.console.slice(e.console.lastIndexOf('\n', e.console.length - 2) + 1).trim();
          // the message's own registers follow it, so the run goes on for a moment (3 ms of lab time)
          if (TRAPS.test(line)) this.trapped = { line, core: e.onCpu1 ? 1 : 0, until: e.labMs() + 3, stack: this.backtrace(e.onCpu1 ? 1 : 0), regs: this.regText(e.onCpu1 ? 1 : 0) };
        }
        return act;
      };
    }
    let idle = -1, since = 0;
    const before = e.onSlice;
    e.onSlice = () => {
      if (before) before();
      if (e.stopReason) return;
      if (this.trapped && !this.trapped.told && e.labMs() >= this.trapped.until) { this.trapped.told = true; e.stopReason = 'trap'; return; }
      if (e.cpu1Started && !this.parkTold && e.m.cores.state().parked) { this.parkTold = true; e.stopReason = 'cpu1'; e.stopCore = 1; return; }
      if (hangMs !== null) {
        const n = e.idleHits || 0; if (n !== idle) { idle = n; since = e.labMs(); } else if (e.labMs() - since > hangMs) { since = e.labMs(); e.stopReason = 'hang'; }
      }
    };
  }
  run(opts = {}) { const r = this.last = this.e.run(opts); if (r.why !== 'labtime') this._dropTemps(); return r; }
  step(n = 1) { for (let i = 0; i < n; i++) { const s = this.e.stepOne(); if (s) return (this.last = s); } return (this.last = { why: 'step', pc: R[PC] >>> 0 }); }
  // one instruction, a call run to its return
  next(opts = {}) {
    const pc = R[PC] >>> 0; let len = 0;
    if (!this.e.hooks.has(pc)) { const b = this.e.rd(pc, 2); len = b[0] === 0xCD ? 5 : b[0] === 0xDD ? 7 : b[0] === 0xFC && b[1] === 0xFF ? 6 : b[0] === 0xFA && b[1] === 0xFF ? 4 : b[0] === 0xF0 && (b[1] & 0xFC) === 0xF0 ? 2 : 0; }
    if (!len) return this.step();
    const sp = R[SP] >>> 0;
    this.breakAt(pc + len, { temp: true, core: 0, when: () => (R[SP] >>> 0) >= sp });
    return this.run(opts);
  }
  // to the return of the function core 0 is in
  finish(opts = {}) {
    const f = this.backtrace(0, { max: 2 })[1]; if (!f) throw new Error('no caller found on the stack');
    this.breakAt(f.ret, { temp: true, core: 0, when: () => (R[SP] >>> 0) >= f.sp });
    return this.run(opts);
  }
  // Call a function of the firmware from where core 0 stands: regs {d0, d1, a0, a1, ...}, stack: the words of further
  // arguments (the first at (4,sp) of the caller, as this ABI's callers put them). Its registers are put back after.
  // The task it interrupts lends its context, so a function that waits (for a queue, a timer) may never come back:
  // maxLabMs ends it, and then the camera is left inside the call. Returns {ok, d0, a0, stop}
  call(fn, { regs = {}, stack = [], maxLabMs = 1000, irq = true } = {}) {
    this._index();
    fn >>>= 0;
    // a function's own `ret` undoes what its caller's call instruction saved, so use the form its callers use
    const forms = this.calls.get(fn - this.base), form = forms ? [...forms].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number) : null;
    const e = this.e, saved = R.slice(), pad = this.pad ??= (() => { const a = e.scratch; e.scratch += 16; return a; })();
    const rel = (fn - pad) | 0, le = [rel & 255, (rel >> 8) & 255, (rel >> 16) & 255, (rel >> 24) & 255];
    e.wr(pad, form ? [0xDD, ...le, form[0], form[1], 0xCB] : [0xFC, 0xFF, ...le, 0xCB, 0xCB]);
    const ret = pad + (form ? 7 : 6), sp = ((R[SP] >>> 0) - 0x100 - 4 * stack.length) & ~7;
    R[SP] = sp | 0; stack.forEach((v, i) => e.w32(sp + 4 + 4 * i, v));
    for (const [k, v] of Object.entries(regs)) { const i = REG.indexOf(k); if (i < 0 || i > 7) throw new Error(`call: no argument register ${k}`); R[i] = v | 0; }
    if (!irq) R[PSW] &= ~0x0800;
    R[PC] = pad | 0; e.passPc[0] = -1;
    this.breakAt(ret, { temp: true, core: 0 });
    const stop = this.run({ maxLabMs }), ok = stop.why === 'breakpoint' && stop.pc === ret, out = { ok, d0: R[0] >>> 0, a0: R[4] >>> 0, stop };
    if (ok) { R.set(saved); e.passPc[0] = -1; }
    return out;
  }
  // ---- the last instructions: a ring of n records of both cores, from now on (slow: every instruction is looked at)
  trace(n) {
    if (!n) { this.e.m.setExecTrace(null); return; }
    const size = n, buf = new Int32Array(size * 12), cores = this.e.m.cores; let k = 0;
    this.ring = { size, count: () => k, at: (i) => buf.subarray(((k - 1 - i) % size) * 12, ((k - 1 - i) % size) * 12 + 12) };
    this.e.m.setExecTrace((pc) => { const o = (k % size) * 12; buf[o] = pc; buf[o + 1] = cores ? cores.cur : 0; for (let i = 0; i < 9; i++) buf[o + 2 + i] = R[i]; buf[o + 11] = S.insns; k++; });
  }
  // oldest first: {pc, core, regs: [d0..a3, sp], insns}
  traceTail(n = Infinity) {
    if (!this.ring) return [];
    const c = Math.min(n, this.ring.count(), this.ring.size), out = [];
    for (let i = c - 1; i >= 0; i--) { const r = this.ring.at(i); out.push({ pc: r[0] >>> 0, core: r[1], regs: Array.from(r.subarray(2, 11), (v) => v >>> 0), insns: r[11] >>> 0 }); }
    return out;
  }
  // ---- what happened
  // a stop as a crash {kind, core, title, pc, detail}, or null when it is an ordinary one
  crashOf(stop) {
    const c = this.e.m.cores;
    if (stop.why === 'fault') return { kind: 'fault', core: 0, pc: stop.pc, code: stop.code, title: `CPU 0: ${FAULTS[stop.code] ?? 'fault ' + stop.code}`, detail: this.e.stderrTail(400) };
    if (stop.why === 'cpu1') { const code = Number(/fault (\d+)/.exec(c.state().parked)?.[1]); return { kind: 'cpu1', core: 1, pc: c.state().pc, code: code || null, title: `CPU 1: ${FAULTS[code] ?? 'stopped'}`, detail: c.state().parked }; }
    if (stop.why === 'trap') return { kind: 'trap', core: this.trapped.core, pc: this.trapped.stack[0].pc, title: `the firmware reported: ${this.trapped.line}`, detail: this.e.console.slice(this.e.console.lastIndexOf(this.trapped.line)).trim() };
    if (stop.why === 'hang') return { kind: 'hang', core: 0, pc: stop.pc, title: 'CPU 0 has stopped being idle: a loop that does not end, or very long work', detail: '' };
    return null;
  }
  // The memory that holds anything, as [{base, bytes, name}]: RAM only, each once (not its uncached alias), in runs of
  // 64 KiB pages that are not all zero. The bytes are views: copy or write them before the camera runs on
  memory() {
    const out = [], seen = new Set(); let cur = null;
    for (let p = 0; p < 0x10000; p++) {
      const r = mem.findRegion(p * 0x10000);
      if (!r || r.kind !== mem.K_RAM || r.off === undefined) { cur = null; continue; }
      const off = r.off + p * 0x10000 - r.base, len = Math.min(0x10000, r.end - p * 0x10000);
      if (off < 0 || seen.has(off)) { cur = null; continue; }
      seen.add(off);
      const w = new Uint32Array(mem.U8.buffer, mem.U8.byteOffset + off, len >> 2);
      if (!w.some((v) => v !== 0)) { cur = null; continue; }
      if (cur && cur.name === r.name && cur.off + cur.len === off) cur.len += len;
      else out.push(cur = { base: p * 0x10000, off, len, name: r.name });
    }
    return out.map((s) => ({ base: s.base >>> 0, name: s.name, bytes: mem.U8.subarray(s.off, s.off + s.len) }));
  }
}

// Memory segments as an ELF file (EM_MN10300, 32-bit little-endian), which IDA, Ghidra, GDB and objdump open with every
// byte at its address: a program header and a section per segment
export function elfFile(segs, entry) {
  const names = segs.map((s) => `${s.name.replace(/^om1\./, '')}.${s.base.toString(16)}`), strs = '\0' + [...names, '.shstrtab'].join('\0') + '\0';
  const n = segs.length, hdr = 52 + 32 * n, data = (hdr + 15) & ~15; let at = data;
  const place = segs.map((s) => { const o = at; at += (s.bytes.length + 15) & ~15; return o; }), str = at, sh = (str + strs.length + 3) & ~3;
  const out = new Uint8Array(sh + 40 * (n + 2)), v = new DataView(out.buffer), w = (o, ...x) => x.forEach((y, i) => v.setUint32(o + 4 * i, y >>> 0, true)), h = (o, ...x) => x.forEach((y, i) => v.setUint16(o + 2 * i, y, true));
  out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]); h(16, 2, 89); w(20, 1, entry, 52, sh, 0); h(40, 52, 32, n, 40, n + 2, n + 1);
  let so = 1;
  segs.forEach((s, i) => {
    w(52 + 32 * i, 1, place[i], s.base, s.base, s.bytes.length, s.bytes.length, 7, 1); out.set(s.bytes, place[i]);
    w(sh + 40 * (i + 1), so, 1, 7, s.base, place[i], s.bytes.length, 0, 0, 1, 0); so += names[i].length + 1;
  });
  for (let i = 0; i < strs.length; i++) out[str + i] = strs.charCodeAt(i);
  w(sh + 40 * (n + 1), so, 3, 0, 0, str, strs.length, 0, 0, 1, 0);
  return out;
}
