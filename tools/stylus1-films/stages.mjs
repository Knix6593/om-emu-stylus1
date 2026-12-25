// The boot lab's --js file: at the end of the run, asks the firmware's own selectors which tables each art code and each stored value gets.
import fs from 'node:fs';
import { R, PC, PSW } from '../../emu/src/boot/bootlab.mjs';
export default (lab, dbg) => { process.on('exit', () => run(lab, dbg)); };
function run(e, dbg) {
  const reg = ['d0', 'd1', 'd2', 'd3', 'a0', 'a1', 'a2', 'a3', 'sp'];
  const buf = e.scratch = (e.scratch + 15) & ~15; e.scratch += 256; const st = buf + 0x80, b = (a, n) => { const o = []; for (let i = 0; i < n; i++) o.push(e.r8(a + i)); return Buffer.from(o).toString('hex'); };
  const piece = (pc, regs, stops, stack = {}) => {
    const s = R.slice(), sp = ((R[8] >>> 0) - 0x300) & ~7; R[8] = sp | 0; R[PSW] &= ~0x0800;
    for (let i = 0; i < 64; i++) e.w32(sp + 4 * i, 0);
    for (const [k, v] of Object.entries(stack)) e.w32(sp + Number(k), v);
    for (const [k, v] of Object.entries(regs)) R[reg.indexOf(k)] = v | 0;
    R[PC] = pc | 0; e.passPc[0] = -1; const ids = stops.map((x) => dbg.breakAt(x, { core: 0 }));
    const r = dbg.run({ maxLabMs: 5 }), out = { pc: r.pc >>> 0, why: r.why }; reg.forEach((k, i) => { out[k] = R[i] >>> 0; });
    ids.forEach((i) => dbg.remove(i)); R.set(s); e.passPc[0] = -1;
    if (r.why !== 'breakpoint' || !stops.includes(out.pc)) out.bad = `${r.why} at ${out.pc.toString(16)}`; return out;
  };
  const h = (v) => (v >>> 0).toString(16), res = { codes: {}, values: {} };
  for (let c = 69; c <= 200; c++) {
    const o = res.codes[c] = {}; let r;
    r = piece(0x7e21ef2f, {}, [0x7e21f1f3, 0x7e21f0d9], { 20: c }); o.look = r.bad ?? (r.pc === 0x7e21f0d9 ? 'default' : b(r.a0, 512)); 
    r = piece(0x7e21e331, { d1: c }, [0x7e21e439, 0x7e21e3e8]); o.sat = r.bad ?? (r.pc === 0x7e21e3e8 ? 'default' : b(r.a3, 4));
    if (c <= 184) { r = piece(0x7e21d97f, { d0: 4 * (c - 9), a2: 0x10000, a3: buf }, [0x7e21df98, 0x7e21de2a, 0x7e21d9a5]); o.six = r.bad ?? (r.pc === 0x7e21df98 ? b(r.a3, 12) + b(r.a2, 12) : 'default'); }
    r = piece(0x7e21cd65, { d0: c }, [0x7e21ce24, 0x7e21ce2b]); o.matrix = r.bad ?? (r.pc === 0x7e21ce24 ? b(r.a1, 18) : 'none');
    r = piece(0x7e2168b7, {}, [0x7e216dd9, 0x7e216d43], { 4: buf, 8: c }); o.chroma = r.bad ?? (r.pc === 0x7e216d43 ? 'default' : [0, 4, 8, 12, 16].map((k) => b(e.r32(buf + k), 16)).join(' ') + ' ' + b(r.d0, 16));
    for (const [d0, d1, v] of [[0, 1, 0], [0, 0, 0], [1, 1, 0], [0, 4, 0x80], [1, 7, 0xc0]]) {
      r = dbg.call(0x7e21be50, { regs: { a0: st, a1: st + 4, d0, d1 }, stack: [0, v, c, 0, st + 8] }); (o.tone ??= []).push(r.ok ? [0, 4, 8].map((k) => b(e.r32(st + k), 512)).join(' ') : 'no return');
    }
    r = dbg.call(0x7e21eb55, { regs: { a0: c, a1: 1, d0: 1 } }); o.twelve = r.ok ? h(r.a0) + (r.a0 > 0x7e000000 ? ':' + (e.r32((e.r32(r.a0) + 3024) >>> 0) >>> 0).toString(16) : '') : 'no return';
  }
  for (const v of [...Array(21).keys()].map((k) => 100 + k)) {
    const o = res.values[v] = {}; let r;
    o.type = [1, 2, 3].map((k) => { const x = dbg.call(0x7e39a9a9 - 0, { regs: { d0: v, d1: k } }); return x.ok ? x.d0 & 0xffff : 'no return'; });
    for (const [n, pc, stop, q] of [['A still', 0x7e349d3b, 0x7e349e38, 'd3'], ['A movie', 0x7e349dbc, 0x7e349e38, 'd3'], ['B still', 0x7e359e7e, 0x7e359f90, 'd2'], ['B movie', 0x7e359eff, 0x7e359f90, 'd2']]) { r = piece(pc, { d1: v }, [stop]); o[n] = r.bad ?? r[q] & 0xff; }
    r = dbg.call(0x7e38b44d, { regs: { d0: v } }); o.kind = r.d0 & 0xffff; r = dbg.call(0x7e5bb4e7, { regs: { d0: v } }); o.isArt = r.d0 & 0xffff;
  }
  fs.writeFileSync(process.env.STAGES_OUT, JSON.stringify(res)); console.log('stages written');
}
