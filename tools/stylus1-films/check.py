#!/usr/bin/env python3
"""Checks a make_films.py mod in the boot lab: which tables the firmware's own selectors give each art code.

  python3 check.py --bin FILE.BIN --epm2mod EPM2MOD_CHECKOUT MOD.json

Boots the stock and the modded firmware (stages.mjs) and compares. A film's code must get that film's tables; every other
code and stored value must be as in stock. It shows the routing, not how a picture looks. Exit status 0: all right.
"""
import argparse, base64, json, os, struct, subprocess, sys, tempfile
ap = argparse.ArgumentParser(); ap.add_argument('--bin', required=True); ap.add_argument('--epm2mod', required=True); ap.add_argument('mod')
o = ap.parse_args(); here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(o.epm2mod, 'cli', 'src'))
from epm2mod.container import parse
from epm2mod.looks.lookfile import decode_record
rom = bytes(parse(open(o.bin, 'rb').read()).blocks[0].payload); at = lambda a, n: rom[a - 0x7E0E1020:a - 0x7E0E1020 + n]
films = {int(c): f for c, f in json.load(open(o.mod))['_films'].items()}
raw = {f['id']: f for f in json.load(open(os.path.join(o.epm2mod, 'data', 'films', 'film-records.json')))['films']}
def lab(patch):
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, 'r.json')
        r = subprocess.run(['node', os.path.join(here, '../../emu/bin/boot.mjs'), 'play', '--model', 'E111', '--bin', o.bin, '--js', os.path.join(here, 'stages.mjs'), *patch, d, 'w:300'], env={**os.environ, 'STAGES_OUT': out}, capture_output=True, text=True)
        if r.returncode or not os.path.exists(out): sys.exit('the boot lab failed:\n' + r.stdout[-1500:] + r.stderr[-1500:])
        return json.load(open(out))
s, m = lab([]), lab(['--patch', o.mod])
hx = lambda f, v: struct.pack('<%d%s' % (len(v), f), *v).hex()
tone = struct.unpack('<256H', at(0x7E3E1018, 512)); bad = same = 0
for c in map(int, s['codes']):
    a, b = s['codes'][str(c)], m['codes'][str(c)]
    if c not in films:
        if a == b: same += 1
        else: bad += 1; print('code %d changed: %s' % (c, [k for k in a if a[k] != b[k]]))
        continue
    L = decode_record(base64.b64decode(raw[films[c]['film']]['record'])); ch = L.chroma
    want = {'look': at(0x7E3EE14C, 512).hex(), 'sat': hx('H', [L.gain] * 2), 'matrix': hx('h', L.matrix),
            'six': hx('h', [x + y for x, y in zip(L.saturation, (-2, 5, 0, 5, 0, 0))]) + hx('h', [x + y for x, y in zip(L.hue, (-1, 3, 4, 0, 0, 0))]),
            'chroma': ' '.join(ch[i:i + 16].hex() for i in (0, 16, 32, 49, 65, 81)),
            'tone': [' '.join(hx('H', [L.curves[k][min(x, 1023)] for x in tone]) for k in range(3))] * 5}
    r = [k for k in want if want[k] != b[k]] + ([] if b['twelve'].endswith(':0') else ['twelve']); bad += bool(r)
    print('ART%-2d %-16s code %-3d %s' % (films[c]['art'], films[c]['film'], c, 'wrong: ' + ', '.join(r) if r else 'ok'))
value = {f['value']: c for c, f in films.items()}
for v in map(int, s['values']):
    b = m['values'][str(v)]
    if v not in value: ok = b == s['values'][str(v)]
    else: c = value[v]; ok = b['type'] == [c] * 3 and all(b[k] == c for k in ('A still', 'A movie', 'B still', 'B movie')) and b['kind'] == b['isArt'] == 1
    if not ok: bad += 1; print('stored value %d: %s' % (v, b))
print('%d other codes as in stock; %d problems' % (same, bad)); sys.exit(bool(bad))
