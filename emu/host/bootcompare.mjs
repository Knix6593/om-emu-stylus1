// boot.mjs compare: the same play steps on the stock firmware and with the mods (--patch, --js, a --bin's own changes
// stay in both): what differs in the screens, the error log and the console. Each run is a process of its own.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function compare(boot, args, opts) {
  if (!opts.patch.length && !opts.js.length) { console.log('compare: nothing to compare: give --patch FILE or --js FILE'); return 2; }
  // the options without the mods, the folder and the steps, which each run gets its own way
  const drop = new Set(['--patch', '--js', '--dump']), rest = []; let left = [opts.outdir, ...opts.steps];
  for (let i = 0; i < args.length; i++) {
    const o = args[i].split('=')[0];
    if (drop.has(o)) { if (!args[i].includes('=')) i++; continue; }
    if (args[i][0] !== '-' && left[0] === args[i]) { left = left.slice(1); continue; }
    rest.push(args[i]);
  }
  const model = ['--model', process.env.OM_EMU_MODEL];
  const steps = opts.steps.some((s) => s.startsWith('shot:')) ? opts.steps : [...opts.steps, 'shot:end'];
  const go = (name, extra) => {
    const dir = path.join(opts.outdir, name); fs.rmSync(dir, { recursive: true, force: true });
    const r = spawnSync(process.execPath, [boot, 'play', ...model, ...rest, ...extra, dir, ...steps], { encoding: 'utf8', maxBuffer: 1 << 28 });
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'log.txt'), r.stderr + r.stdout);
    return { dir, code: r.status, out: r.stdout, err: r.stderr, last: r.stdout.trim().split('\n').at(-1) };
  };
  const A = go('stock', []), B = go('modded', [...opts.patch.flatMap((f) => ['--patch', f]), ...opts.js.flatMap((f) => ['--js', f])]);
  let same = A.code === B.code;
  const state = (r) => (r.code === 0 ? 'ran to the end' : r.code === 4 ? r.out.slice(r.out.indexOf('CRASH')).trim() : `ended with exit status ${r.code}: ${(r.err || r.out).trim().split('\n').at(-1)}`);
  console.log(`stock:  ${state(A)}\nmodded: ${state(B)}`);
  for (const s of steps.filter((x) => x.startsWith('shot:')).map((x) => x.slice(5) + '.png')) {
    const [a, b] = [A, B].map((r) => { try { return fs.readFileSync(path.join(r.dir, s)); } catch { return null; } });
    const eq = a && b && a.equals(b); if (!eq) same = false;
    console.log(`  ${s}: ${!a || !b ? `missing in ${!a ? 'stock' : 'modded'}` : eq ? 'the same' : 'DIFFERENT'}`);
  }
  const errs = [A, B].map((r) => /\| errors (.*)$/.exec(r.last)?.[1] ?? '');
  const codes = errs.map((t) => t.split(' ; ').map((x) => x.replace(/^[\d.]+ /, '')).join(' ; '));
  if (codes[0] !== codes[1]) { same = false; console.log(`  error log: stock "${errs[0]}", modded "${errs[1]}"`); }
  console.log(same ? 'the same in everything looked at' : `different (screens and logs in ${opts.outdir}/stock and ${opts.outdir}/modded)`);
  return same ? 0 : 1;
}
