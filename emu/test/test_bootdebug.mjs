// The boot lab's debugger, crash reports and mods (src/boot/debug.mjs, src/boot/mods.mjs; docs/boot-debug.md), no
// firmware needed: a machine on a small made-up program, in a child on the E111 board (the model is fixed at import).
//   node emu/test/test_bootdebug.mjs
import { spawnSync } from 'node:child_process';

const SELF = new URL(import.meta.url).pathname;
export function bootDebugUnits() {
  const r = spawnSync(process.execPath, [SELF, '--child'], { env: { ...process.env, OM_EMU_MODEL: 'E111' }, encoding: 'utf8', maxBuffer: 1 << 26 });
  try { const res = JSON.parse(r.stdout.trim().split('\n').pop()); if (r.status === 0) return res; } catch { /* below */ }
  return { checks: 1, bad: [`the E111 child exited ${r.status}: ${(r.stdout + r.stderr).trim().slice(-800)}`], skipped: [] };
}

async function units() {
  const bad = []; let checks = 0;
  const ok = (c, what) => { checks++; if (!c) bad.push(what); };
  const { BootLab, R, PC, SP } = await import('../src/boot/bootlab.mjs');
  const { BootDebug, readSymbols, elfFile } = await import('../src/boot/debug.mjs');
  const { applyMods, PatchRefused } = await import('../src/boot/mods.mjs');
  // main at +0x20 calls f (+0x40) in a loop; f calls g (+0x60), which adds 1 to d0; +0x80: break
  const base = 0x7E0E1020, rom = new Uint8Array(0x1000).fill(0xCB), put = (o, b) => rom.set(b, o);
  put(0x20, [0xCD, 0x20, 0x00, 0x00, 0x04, 0xCA, 0xFB]);                    // call f,[],4 ; bra main
  put(0x40, [0xCD, 0x20, 0x00, 0x00, 0x04, 0xDF, 0x00, 0x04]);              // call g,[],4 ; ret [],4
  put(0x60, [0x40, 0xDF, 0x00, 0x04]); put(0x80, [0xFF]);                   // inc d0 ; ret [],4 ; break
  const lab = new BootLab({ rom, blocks: [], cores: { second: 1, quantum: 1000, vectorPage: 0x7E110000 } });
  Object.assign(lab, { console: '', errLog: [], model: 'T' });
  const conPc = base + 0x100; lab.hook(conPc, 'S-CONSOLE', () => { lab.console += String.fromCharCode(R[0] & 0xff); lab.ret(); });
  const dbg = new BootDebug(lab, { base, symbols: readSymbols('0x7E0E1080 g_adds_one\n') });
  dbg.watchCrashes({ hangMs: null });
  R.fill(0); R[PC] = (base + 0x20) | 0; R[SP] = 0x61000000;
  // breakpoints, the stack, steps
  const id = dbg.breakAt(base + 0x60, { skip: 2 }); let r = dbg.run({ maxLabMs: 5 });
  ok(r.why === 'breakpoint' && r.pc === base + 0x60 && R[0] === 2, `a breakpoint after two passes (${JSON.stringify(r)}, d0 ${R[0]})`);
  const bt = dbg.backtrace();
  ok(bt.length === 3 && bt.every((f) => f.sure === 'yes') && bt[1].pc === base + 0x40 && bt[2].pc === base + 0x20, `the call stack (${JSON.stringify(bt)})`);
  ok(dbg.name(base + 0x61) === 'g_adds_one+0x1' && dbg.addr('g_adds_one+1') === base + 0x61, 'a name both ways');
  dbg.step(); ok((R[PC] >>> 0) === base + 0x61 && R[0] === 3, 'a step');
  r = dbg.finish({ maxLabMs: 5 }); ok((R[PC] >>> 0) === base + 0x45, `finish (${h(R[PC])})`);
  ok(dbg.remove(id) && !dbg.listPoints().length, 'a breakpoint deleted');
  R[PC] = (base + 0x20) | 0; r = dbg.next({ maxLabMs: 5 }); ok((R[PC] >>> 0) === base + 0x25, `next over a call (${h(R[PC])})`);
  // a call and its registers
  const before = R.slice(), c = dbg.call(base + 0x40, { regs: { d0: 41 } });
  ok(c.ok && c.d0 === 42 && R.every((v, i) => v === before[i]), `call f(41) (${JSON.stringify(c)})`);
  // the recorder, a watchpoint, the crash
  dbg.trace(8); dbg.run({ maxLabMs: 1 }); const t = dbg.traceTail(); dbg.trace(0);
  ok(t.length === 8 && t.every((x, i) => i === 0 || x.insns > t[i - 1].insns), 'the last 8 instructions, in order');
  dbg.watchAt(0x60FFFFF8, 16, 'w'); R[SP] = 0x61000000; r = dbg.run({ maxLabMs: 5 }); ok(r.why === 'watch' && r.watch.dir === 'w', `a watchpoint on the stack (${JSON.stringify(r)})`);
  dbg.remove(dbg.watches[0].id);
  R[PC] = (base + 0x80) | 0; r = dbg.run({ maxLabMs: 5 }); const cr = dbg.crashOf(r);
  ok(cr?.kind === 'fault' && cr.code === 5 && cr.pc === base + 0x80, `a crash (${JSON.stringify(cr)})`);
  ok(dbg.crashOf({ why: 'labtime', pc: 0 }) === null, 'the end of the time is no crash');
  // the memory as an ELF: the program at its address
  const seg = dbg.memory(), elf = elfFile(seg, base), v = new DataView(elf.buffer), n = v.getUint16(44, true); let found = false;
  for (let i = 0; i < n; i++) { const p = 52 + 32 * i, at = v.getUint32(p + 8, true), len = v.getUint32(p + 16, true); if (base >= at && base < at + len) found = elf[v.getUint32(p + 4, true) + base - at + 0x60] === 0x40; }
  ok(v.getUint16(18, true) === 89 && found, 'the ELF holds the program at its address');
  // mods
  const blocks = [{ data: Uint8Array.from([1, 2, 3, 4]) }, { data: Uint8Array.from([65, 0, 66, 0, 65, 0, 66, 0]) }], file = (ops, x = {}) => ({ name: 'm', text: JSON.stringify({ ops, ...x }) });
  const op = (offset, expect, neu) => ({ type: 'bytes', block: '0', offset, expect, new: neu });
  const m = applyMods([file([op('0x1', '0203', '0909')]), file([op(2, '09', '07')])], blocks);
  ok(m.blocks[0].data.join() === '1,9,7,4' && blocks[0].data.join() === '1,2,3,4', 'two mods, the second on the first\'s bytes, the stock block untouched');
  ok(applyMods([file([{ type: 'utf16-replace-all', block: 1, old: 'AB', new: 'CD', count: 2 }])], blocks).blocks[1].data.join() === '67,0,68,0,67,0,68,0', 'a text replaced everywhere');
  const refused = (files, o) => { try { applyMods(files, blocks, o); return false; } catch (e) { return e instanceof PatchRefused; } };
  ok(refused([file([op(0, '05', '06')])]) && refused([file([op(3, '0405', '0000')])]) && refused([file([op(0, '01', '0102')])]) && refused([file([op(0, '01', '02')], { base_sha256: 'aa' })], { sha256: 'bb' }), 'wrong old bytes, past the end, lengths that differ, another firmware');
  return { checks, bad, skipped: [] };
  function h(x) { return (x >>> 0).toString(16); }
}
if (process.argv[2] === '--child') console.log(JSON.stringify(await units()));
else if (process.argv[1] === SELF) { const r = bootDebugUnits(); console.log(r.bad.length ? r.bad.join('\n') : `${r.checks} checks passed`); process.exit(r.bad.length ? 1 : 0); }
