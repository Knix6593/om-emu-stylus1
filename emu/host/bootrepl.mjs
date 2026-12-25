// boot.mjs debug: the debugger's commands (src/boot/debug.mjs), a line each from stdin: typed, or piped in for a script
// (docs/boot-debug.md). Addresses: hex, a name from --symbols, sub_XXXXXXXX or a register, each with +N or -N.
import fs from 'node:fs';
import readline from 'node:readline';
import { R, PC, PSW, h8 } from '../src/boot/bootlab.mjs';

const HELP = `run
  c [MS]              go on (for MS of lab time; without: until something stops it, at most 60 s of lab time)
  s [N]               one instruction (N of them)
  n                   one instruction, a call run to its return
  f                   run to the return of this function
  STEP                any play step: key:MENU, w:500, dial:ART, shot:NAME, dump:NAME, ...
stop at
  b ADDR [cpu0|cpu1] [if REG==VALUE] [skip N]     a breakpoint
  watch ADDR[:LEN] [r|w|rw]                        a watchpoint (LEN 4, w)
  l                   list them          d ID     delete one
look
  r                   registers          bt        who called whom
  cpu 0|1             the core r, bt and u look at
  x ADDR [LEN]        memory, hex        w ADDR [N]   words, with names
  str ADDR            a string           u [ADDR] [N]   disassembly
  tasks               the tasks          con [N]   the debug console's last lines
  err [N]             the error log      sym ADDR  the name of an address
  trace N             record the last N instructions from now on (0: stop); t [N] shows them
change
  set REG VALUE       a register         poke ADDR HEX   memory
  call FN [d0=..] [d1=..] [a0=..] [a1=..] [stack=A,B]   call a function; its registers are put back after
  force FN VALUE      FN returns VALUE from now on, without running (unforce FN)
  q                   quit`;

export async function debugSession({ dbg, e, opts, doStep, tasks, ifCrashed, codeAt, disasm, stackText, withNames }) {
  const say = (s) => console.log(s), num = (t) => { const v = Number(/^[+-]?(0x[0-9a-f]+|\d+)$/i.test(t) ? t : `0x${t}`); if (!Number.isFinite(v)) throw new Error(`"${t}" is not a number`); return v; };
  let core = 0;
  const where = (r) => {
    if (r.core !== undefined) core = r.core; else if (r.why !== 'watch') core = 0;
    if (r.why === 'watch' && r.watch) say(`watch: ${r.watch.dir === 'w' ? 'wrote' : 'read'} ${h8(r.watch.value)} (${r.watch.size} bytes) at ${h8(r.watch.addr)}, by ${dbg.name(r.watch.pc)}`);
    else if (r.why !== 'step') say(`stopped: ${r.why}${r.why === 'labtime' ? ' (the time asked for is over)' : ''}, CPU ${core}, lab ms ${e.labMs().toFixed(3)}`);
    say(codeAt(dbg, dbg.regs(core)[PC] >>> 0, 2, 3).join('\n'));
  };
  const zero = (f) => { if (core) say('(stepping moves CPU 0; stop CPU 1 with a breakpoint: b ADDR cpu1)'); f(); };
  const ended = (r) => { if (!ifCrashed(r, { exit: false })) return false; core = r.core ?? 0; say(codeAt(dbg, dbg.regs(core)[PC] >>> 0, 3, 2).join('\n')); return true; };
  const show = (r) => { if (!ended(r)) where(r); };
  // a step that a breakpoint interrupts reports it and is over
  class Stopped extends Error {}
  const run = (ms) => { const r = dbg.run({ maxLabMs: ms, maxMs: 600000 }); if (r.why !== 'labtime') { show(r); throw new Stopped(); } };
  const steps = (list) => { try { for (const s of list) doStep(s, run); return true; } catch (x) { if (!(x instanceof Stopped)) throw x; return false; } };
  const cmds = {
    help: () => say(HELP),
    c: (a) => show(dbg.run({ maxLabMs: a[0] ? Number(a[0]) : 60000, maxMs: 600000 })),
    s: (a) => zero(() => show(dbg.step(a[0] ? Number(a[0]) : 1))), n: () => zero(() => show(dbg.next({ maxLabMs: 60000 }))), f: () => zero(() => show(dbg.finish({ maxLabMs: 60000 }))),
    b: (a) => {
      const o = {}, pc = dbg.addr(a[0], core); let i = 1;
      while (i < a.length) {
        if (/^cpu[01]$/.test(a[i])) o.core = Number(a[i++][3]);
        else if (a[i] === 'skip') { o.skip = Number(a[i + 1]); i += 2; }
        else if (a[i] === 'if') { const m = /^(\w+)==(\w+)$/.exec(a[i + 1] ?? ''); if (!m) throw new Error('if REG==VALUE, without spaces'); const v = num(m[2]) >>> 0; dbg.addr(m[1]); o.when = (c) => dbg.addr(m[1], c) === v; i += 2; }
        else throw new Error(`b: what is "${a[i]}"?`);
      }
      say(`breakpoint ${dbg.breakAt(pc, o)} at ${dbg.name(pc)} (${h8(pc)})`);
      if (e.m.cores.ctx[1].halts.has(pc)) say('  (CPU 1 sleeps there, which does not count as an arrival: only CPU 0 stops)');
    },
    watch: (a) => { const [at, len] = a[0].split(':'); const k = a[1] ?? 'w'; if (!['r', 'w', 'rw'].includes(k)) throw new Error('watch ADDR[:LEN] r, w or rw'); const p = dbg.addr(at, core); say(`watchpoint ${dbg.watchAt(p, len ? num(len) : 4, k)} at ${h8(p)}`); },
    l: () => say(dbg.listPoints().map((p) => (p.at !== undefined ? `${p.id}  break ${h8(p.at)} ${p.name}  ${p.hits} hits` : `${p.id}  watch ${p.watch} ${p.kind}`)).join('\n') || 'none'),
    d: (a) => say(dbg.remove(Number(a[0])) ? 'deleted' : `no breakpoint or watchpoint ${a[0]}`),
    r: () => say(`CPU ${core}, ${dbg.name(dbg.regs(core)[PC])}\n${dbg.regText(core)}`), bt: () => say(stackText(dbg.backtrace(core))),
    cpu: (a) => { if (a[0] === '1' && !e.cpu1Started) throw new Error('CPU 1 has not started yet'); core = a[0] === '1' ? 1 : 0; cmds.r(); },
    x: (a) => { const p = dbg.addr(a[0], core), b = e.rd(p, a[1] ? num(a[1]) : 64); for (let i = 0; i < b.length; i += 16) { const l = [...b.subarray(i, i + 16)]; say(`${h8(p + i)}  ${l.map((v) => v.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${l.map((v) => (v > 31 && v < 127 ? String.fromCharCode(v) : '.')).join('')}`); } },
    w: (a) => { const p = dbg.addr(a[0], core); for (let i = 0; i < (a[1] ? num(a[1]) : 8); i++) { const v = e.r32(p + 4 * i); say(`${h8(p + 4 * i)}  ${h8(v)}${v >= dbg.base && v < dbg.end ? '  ' + dbg.name(v) : ''}`); } },
    str: (a) => say(e.cstr(dbg.addr(a[0], core))), sym: (a) => say(dbg.name(dbg.addr(a[0], core))),
    u: (a) => { const p = a[0] ? dbg.addr(a[0], core) : dbg.regs(core)[PC] >>> 0, n = a[1] ? num(a[1]) : 12, d = disasm(p, e.rd(p, 8 * n)); if (!d) throw new Error('no disassembler: set OM_OBJDUMP'); say(d.slice(0, n).map((x) => `  ${h8(x.pc)}  ${withNames(dbg, x.text)}`).join('\n')); },
    tasks: () => { for (const c of e.cpu1Started ? [0, 1] : [0]) say(`CPU ${c}\n` + tasks(e, c).filter((t) => t.state !== 'DMT').map((t) => `  ${t.id.toString(16).padStart(4)} ${String(t.state).padEnd(3)} sp ${h8(t.sp)}  entry ${dbg.name(t.entry)}`).join('\n')); },
    con: (a) => say(e.console.split('\n').filter((l) => l.trim()).slice(-(a[0] ? num(a[0]) : 20)).join('\n')), err: (a) => say(e.errLog.slice(-(a[0] ? num(a[0]) : 12)).join('\n') || 'none'),
    trace: (a) => { dbg.trace(num(a[0] ?? '1000')); }, t: (a) => say(dbg.traceTail(a[0] ? num(a[0]) : 20).map((r) => `cpu${r.core} ${h8(r.pc)} ${dbg.name(r.pc).padEnd(28)} d0=${r.regs[0].toString(16)} a0=${r.regs[4].toString(16)} sp=${r.regs[8].toString(16)}`).join('\n') || 'nothing recorded (trace N first)'),
    set: (a) => { const i = ['d0', 'd1', 'd2', 'd3', 'a0', 'a1', 'a2', 'a3', 'sp', 'pc'].indexOf(a[0]); if (i < 0) throw new Error(`no register ${a[0]}`); dbg.regs(core)[i] = dbg.addr(a[1], core) | 0; },
    poke: (a) => { if (!/^([0-9a-f]{2})+$/i.test(a[1] ?? '')) throw new Error('poke ADDR HEX'); e.wr(dbg.addr(a[0], core), Buffer.from(a[1], 'hex')); },
    call: (a) => {
      const regs = {}; let stack = [];
      for (const x of a.slice(1)) { const [k, v] = x.split('='); if (v === undefined) throw new Error(`call: ${x}: NAME=VALUE`); if (k === 'stack') stack = v.split(',').map((y) => dbg.addr(y, 0)); else regs[k] = dbg.addr(v, 0); }
      const r = dbg.call(dbg.addr(a[0], 0), { regs, stack });
      if (r.ok) say(`returned d0 = ${h8(r.d0)} (${r.d0 | 0}), a0 = ${h8(r.a0)}`); else if (r.stop.why === 'labtime') say('it did not return within 1 s of lab time: the camera is left inside the call'); else show(r.stop);
    },
    force: (a) => { const p = dbg.addr(a[0], 0), v = num(a[1] ?? '0'); if (e.hooks.has(p) && e.hooks.get(p).name !== 'force') throw new Error(`${dbg.name(p)} is already the emulator's stand-in ${e.hooks.get(p).name}`); e.hook(p, 'force', () => e.ret(v)); say(`${dbg.name(p)} returns ${h8(v)}`); },
    unforce: (a) => { const p = dbg.addr(a[0], 0); if (e.hooks.get(p)?.name === 'force') e.unhook(p); },
  };
  Object.assign(cmds, { h: cmds.help, '?': cmds.help, continue: cmds.c, step: cmds.s, next: cmds.n, finish: cmds.f, break: cmds.b, regs: cmds.r });
  const tty = process.stdin.isTTY, rl = readline.createInterface({ input: process.stdin, output: tty ? process.stdout : undefined, prompt: '(cam) ' });
  if (opts.steps.length) steps(opts.steps); else if (tty) say('The camera stands at its reset. c 1500 boots it to the shooting screen; help lists the commands.');
  if (tty) rl.prompt();
  for await (const line of rl) {
    const l = line.replace(/#.*/, '').trim();
    if (l) {
      if (!tty) say(`> ${l}`);
      const [k, ...a] = l.split(/\s+/);
      if (k === 'q' || k === 'quit') break;
      try { if (Object.hasOwn(cmds, k)) cmds[k](a); else if (/^(w|key|pin|adc|tilt|port|dial|shot|dump):/.test(k)) steps([k]); else say(`"${k}"? help lists the commands`); } catch (x) { say(`error: ${x.message}`); }
    }
    if (tty) rl.prompt();
  }
  rl.close();
}
