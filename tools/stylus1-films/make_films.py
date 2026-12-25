#!/usr/bin/env python3
"""Film simulations in the Stylus 1's art filters (E111, firmware 2.004): writes an EPM2Mod-form patch spec.

  python3 make_films.py --bin FILE.BIN --epm2mod EPM2MOD_CHECKOUT --out OUT.json [ART1=portra-400 ...]

GNU as and ld for mn10300: $OM_AS, $OM_LD. The film numbers are read from the EPM2Mod checkout (data/films/film-records.json, see its README for the sources and their licenses). The
way in follows EPM2Mod's gen/stock-films/structure.py; every address was found again on this firmware. Here the film
tables are flash data, not RAM filled from the card. ARTn=olympus keeps a slot's stock filter.
"""
import argparse, base64, hashlib, json, os, struct, subprocess, sys, tempfile
ap = argparse.ArgumentParser()
for a in ('bin', 'epm2mod', 'out'): ap.add_argument('--' + a, required=True)
ap.add_argument('choice', nargs='*')
o = ap.parse_args()
sys.path.insert(0, os.path.join(o.epm2mod, 'cli', 'src'))
from epm2mod.container import parse
from epm2mod.looks.lookfile import decode_record
BASE = 0x7E0E1020
BIN = open(o.bin, 'rb').read(); SHA = hashlib.sha256(BIN).hexdigest()
assert SHA == '48557bf653b1fff945ce4e5815f16cb904e05df2bd787e7f285ed9e17ac7bdef', 'not the stock E111 2.004 file'
STOCK, TEXT = (bytes(b.payload) for b in parse(BIN).blocks[:2]); m, t = bytearray(STOCK), bytearray(TEXT)
u32 = lambda a, b=STOCK: struct.unpack_from('<I', b, a - BASE)[0]
u16s = lambda a, n: struct.unpack_from('<%dH' % n, STOCK, a - BASE)
notes = []                                   # (address, length, what)
def put(a, new, what, old=None):
    if old is not None: assert STOCK[a - BASE:a - BASE + len(old)] == old, (hex(a), what, STOCK[a - BASE:a - BASE + len(old)].hex())
    m[a - BASE:a - BASE + len(new)] = new; notes.append((a, len(new), what))
def putw(a, w, what, old=None): put(a, struct.pack('<I', w), what, None if old is None else struct.pack('<I', old))

# menu entry: name, value stored by the camera, value stored for the film (the firmware tests 104, 108, 109 and 119 in
# many places, so those entries store an unused one), the film's art code, its default film, a short name
ENTRIES = [('Pop Art', 100, 100, 79, 'portra-400'), ('Soft Focus', 101, 101, 75, 'gold-200'), ('Pale&Light Color', 102, 102, 71, 'superia-400'),
           ('Light Tone', 103, 103, 72, 'superia-reala'), ('Grainy Film', 104, 111, 94, 'natura-1600'), ('Pin Hole', 105, 105, 92, 'kodachrome'),
           ('Diorama', 106, 106, 125, 'ektachrome'), ('Cross Process', 107, 107, 85, 'velvia-50'), ('Gentle Sepia', 108, 112, 98, 'vision3-500t'),
           ('Dramatic Tone', 109, 114, 144, 'fp-100c'), ('Key Line', 119, 115, 156, 'tri-x')]
SHORT = {'Portra 400': 'Portra', 'Gold 200': 'Gold', 'Superia 400': 'Superia', 'Superia Reala': 'Reala', 'Natura 1600': 'Natura', 'Kodachrome': 'Kodachr.', 'Ektachrome': 'Ektachr.', 'Velvia 50': 'Velvia', 'Vis 500T': '500T'}
raw = {f['id']: f for f in json.load(open(os.path.join(o.epm2mod, 'data', 'films', 'film-records.json')))['films']}
pick = {i + 1: e[4] for i, e in enumerate(ENTRIES)}
for c in o.choice:
    k, v = c.split('='); n = int(k[3:]); assert 1 <= n <= 11 and (v in raw or v == 'olympus'), c; pick[n] = v
slots = [(i, *e[:4], raw[pick[i + 1]]) for i, e in enumerate(ENTRIES) if pick[i + 1] != 'olympus']

# ---- the tone curves and the rest go where the firmware keeps second to fourth copies of nine tone records' tables:
# each record names 8 tables, and tables 2, 4, 6 are the same bytes as 0, and 3, 5, 7 as 1. The records are pointed at
# the first copies, which frees 0x2400 bytes three times. Natural's records (0x7E41EF58, EF78) and 0x7E41F0B8 stay.
for r in range(0x7E41EF98, 0x7E41F0B8, 32):
    p = [u32(r + 4 * i) for i in range(8)]
    for i in range(2, 8):
        assert STOCK[p[i] - BASE:p[i] - BASE + 512] == STOCK[p[i & 1] - BASE:p[i & 1] - BASE + 512]
        assert STOCK.count(struct.pack('<I', p[i])) == 1, hex(p[i])
        putw(r + 4 * i, p[i & 1], 'stock tone record: table %d is the same as table %d' % (i, i & 1), p[i])
AREAS = [(0x7E3E4818, 0x7E3E6C18), (0x7E3E7818, 0x7E3E9C18), (0x7E3EA818, 0x7E3ECC18)]
TONES = [AREAS[k // 6][0] + 1536 * (k % 6) for k in range(12)]
BODY = AREAS[2]
base_tone = u16s(0x7E3E1018, 256)            # Natural's tone table: the film's curve is read at these values
D_SAT, D_HUE = (-2, 5, 0, 5, 0, 0), (-1, 3, 4, 0, 0, 0)   # six-axis: Stylus 1 minus E-PM2 for the same color setting

s = ['.am33_2', '.section .body,"ax"']
A = lambda **k: s.append(ASM % k)
s.append('''FILM_TONE:                      # a1 = the film's three tone records
    extbu d2
    movbu (28,sp),d3
    mov d2,d0
    mov d3,d1
    mov (a1),a0
    call 0x7e21bdf2,[d2,d3],8
    mov a0,(a2)
    mov d2,d0
    mov d3,d1
    mov (4,a1),a0
    call 0x7e21bdf2,[d2,d3],8
    mov a0,(a3)
    mov (8,a1),a0
    jmp 0x7e21bf12
FILM_CHROMA:                    # d1 = the film's 97 chroma bytes: the six pointers of a stock handler
    mov (4,sp),a0
    mov d1,(a0)
    mov d1,d0
    add 16,d0
    mov d0,(4,a0)
    add 16,d0
    mov d0,(8,a0)
    add 17,d0
    mov d0,(12,a0)
    add 16,d0
    mov d0,(16,a0)
    add 16,d0
    add 20,a0
    jmp 0x7e216dd9
FILM_LOOK:
    mov 0x7e3ee14c,a0
    jmp 0x7e21f1f3
FILM_NO12:                      # no 12-region table
    mov NO12,a0
    retf [d2,d3,a2,a3],20''')
ASM = '''TONE%(c)d: mov REC%(c)d,a1
    jmp FILM_TONE
SAT%(c)d: mov DSAT%(c)d,a3
    jmp 0x7e21e439
SIX%(c)d: mov DSIX%(c)d,a3
    mov DHUE%(c)d,a2
    jmp 0x7e21df98
CHR%(c)d: mov DCHR%(c)d,d1
    jmp FILM_CHROMA
TYPE%(c)d: mov %(c)d,d2
    jmp 0x7e39aaf0
LVA%(c)d: mov %(c)d,d3
    jmp 0x7e349e38
LVB%(c)d: mov %(c)d,d2
    jmp 0x7e359f90'''
data = ['.balign 4']
words = lambda v, d='.short': '%s %s' % (d, ', '.join(str(int(x)) for x in v))
for k, (i, name, stock, val, c, f) in enumerate(slots):
    look = decode_record(base64.b64decode(f['record'])); assert hasattr(look, 'curves'), f['id'] + ' is a two-table black-and-white look'
    A(c=c)
    for ch in range(3): put(TONES[k] + 512 * ch, struct.pack('<256H', *(look.curves[ch][min(x, 1023)] for x in base_tone)), 'ART%d %s: tone, channel %d' % (i + 1, f['name'], ch))
    data += ['REC%d: .long R%d_0, R%d_1, R%d_2' % (c, c, c, c)] + ['R%d_%d: .long %s' % (c, ch, ', '.join(['%#x' % (TONES[k] + 512 * ch)] * 8)) for ch in range(3)]
    data += ['DSAT%d: %s' % (c, words([look.gain] * 2)), 'DSIX%d: %s' % (c, words(a + b for a, b in zip(look.saturation, D_SAT))), 'DHUE%d: %s' % (c, words(a + b for a, b in zip(look.hue, D_HUE))),
             'DMAT%d: %s' % (c, words(look.matrix)), 'DCHR%d: %s' % (c, words(look.chroma, '.byte')), '.balign 4']
s.append('FILM_MATRIX:                    # d0 = art code, d3 = where the matrix goes\n' + '\n'.join('    cmp %d,d0\n    beq MAT%d' % (e[4], e[4]) for e in slots))
s.append('''    cmp 70,d0
    beq 1f
    cmp 79,d0
    beq 1f
    jmp 0x7e21cd6d
1:  jmp 0x7e21cd78
2:  mov d3,a0
    jmp 0x7e21ce24''')
s += ['MAT%d: mov DMAT%d,a1\n    bra 2b' % (e[4], e[4]) for e in slots]
FLAT = 0x7E41F648                            # a stock 12-region descriptor: {table, 12 weight tables}
iso = struct.unpack_from('<12I', STOCK, FLAT + 4 - BASE); assert all(u16s(a, 12) == (256,) * 12 for a in iso)
s += data + ['NO12: .long NO12_OFF - 3024, %s' % ', '.join('%#x' % a for a in iso), 'NO12_OFF: .long 0']
if any(e[4] == 85 for e in slots): s.append('FILM_HUE: jmp 0x7e1f56e6')
s += ['.section .mhook,"ax"', 'jmp FILM_MATRIX', 'nop']
with tempfile.TemporaryDirectory() as d:
    p = lambda n: os.path.join(d, n)
    src = '\n'.join(s) + '\n'
    import re
    calls = sorted(set(re.findall(r'(?:jmp|call) 0x([0-9a-f]{8})', src)))
    src = re.sub(r'(jmp|call) 0x([0-9a-f]{8})', r'\1 s_\2', src)
    open(p('a.s'), 'w').write(src); open(p('a.ld'), 'w').write(''.join('s_%s = 0x%s;\n' % (a, a) for a in calls) + 'SECTIONS { .body %#x : { *(.body) } .mhook 0x7e21cd65 : { *(.mhook) } /DISCARD/ : { *(.text) *(.data) *(.bss) } }\n' % BODY[0])
    subprocess.run([os.environ['OM_AS'], '-o', p('a.o'), p('a.s')], check=True)
    subprocess.run([os.environ['OM_LD'], '--no-warn-rwx-segments', '--no-relax', '-T', p('a.ld'), '-e', '0', '-o', p('a.elf'), p('a.o')], check=True)
    e = open(p('a.elf'), 'rb').read()
shoff, shn, stri = struct.unpack_from('<I', e, 32)[0], struct.unpack_from('<H', e, 48)[0], struct.unpack_from('<H', e, 50)[0]
S = [struct.unpack_from('<10I', e, shoff + 40 * i) for i in range(shn)]
z = lambda a: e[a:e.index(b'\0', a)].decode()
sec, sym = {}, {}
for x in S:
    sec[z(S[stri][4] + x[0])] = e[x[4]:x[4] + x[5]]
    if x[1] == 2:
        for k in range(x[5] // 16):
            n, v = struct.unpack_from('<II', e, x[4] + 16 * k); nm = z(S[x[6]][4] + n)
            if nm and not nm.startswith('s_') and v: sym[nm] = v
body = sec['.body']; assert len(body) <= BODY[1] - BODY[0], len(body)
put(BODY[0], body, 'code and tables of the film codes')
put(0x7E21CD65, sec['.mhook'], 'art matrix: the compare chain -> FILM_MATRIX', bytes.fromhex('a046c811a04f')); assert len(sec['.mhook']) == 6

# ---- the color stages' tables
def hash_put(table, n, key, target, what, old_default):
    k = key & (n - 1)
    while True:
        kk = struct.unpack_from('<I', m, table + 8 * k - BASE)[0]
        if kk == key or kk == 0: break
        k = (k + 1) % n
    if kk == 0: assert struct.unpack_from('<I', m, table + 8 * k + 4 - BASE)[0] == old_default, (what, hex(table))
    put(table + 8 * k, struct.pack('<II', key, target), what)
def hash_get(table, n, key):
    k = key & (n - 1)
    while u32(table + 8 * k) not in (key, 0): k = (k + 1) % n
    assert u32(table + 8 * k) == key; return u32(table + 8 * k + 4)
for i, name, stock, val, c, f in slots:
    w = 'ART%d %s, code %d: ' % (i + 1, f['name'], c)
    hash_put(0x7E41FF68, 32, c - 70, sym['TONE%d' % c], w + 'tone', 0x7E21BF21)
    putw(0x7E4206F8 + 4 * (c - 8), sym['FILM_LOOK'], w + 'look')
    putw(0x7E420328 + 4 * (c - 69), sym['SAT%d' % c], w + 'saturation')
    putw(0x7E420068 + 4 * (c - 9), sym['SIX%d' % c], w + 'six-axis')
    putw(0x7E41EA90 + 4 * (c - 69), sym['CHR%d' % c], w + 'chroma')
    hash_put(0x7E4204F8, 64, c - 8, sym['FILM_NO12'], w + '12-region', 0x7E21EC9C)
    # which code a stored value gives: stills (art_GetFilterType), and live view's two functions, still and movie table
    r = 4 * (val - 100)
    assert u32(0x7E4F6F70 + 8 * (val - 99)) == val - 99
    putw(0x7E4F6F70 + 8 * (val - 99) + 4, sym['TYPE%d' % c], w + 'art_GetFilterType')
    for tab, st, what in ((0x7E4A7ED8, 'LVA', 'live view A, still'), (0x7E4A7E84, 'LVA', 'live view A, movie'), (0x7E4B0E74, 'LVB', 'live view B, still'), (0x7E4B0E20, 'LVB', 'live view B, movie')):
        putw(tab + r, sym['%s%d' % (st, c)], w + what)
    putw(0x7E4F3EB4 + r, 0x7E38B463, w + 'record kind: color only')
    putw(0x7E4F3F08 + r, 0x7E38B78A, w + 'EXIF: no art filter')
    if val != stock:
        putw(0x7E842E1C + r, 0x7E5BB4FD, w + 'is an art filter')
        for tab, like, what in ((0x7E4B9BBC, 100, 'movie tag'), (0x7E4F379C, 100, 'record class'), (0x7E4F456C, 100, 'record class 2'), (0x7E8E56B8, stock, 'menu name'), (0x7E8E57B8, stock, 'menu place')):
            hash_put(tab, 32, val, hash_get(tab, 32, like), w + what + ' as value %d' % like, u32(tab + (8 * 20 if tab < 0x7E500000 else 0) + 4) if tab >= 0x7E500000 else u32(tab + 4))
        k = i; b1, b0 = bytes([val]), bytes([stock])
        for a in (0x7E4E6D88 + 64 * k, 0x7E4E8F88 + 64 * k, 0x7E4E9448 + 64 * k, 0x7E4C2046 + 8 * k): put(a, b1, w + 'stored value in the menu lists', b0)
        put({104: 0x7E4CD7E4, 108: 0x7E4CE1AC, 109: 0x7E4CE4EC, 119: 0x7E4CE82C}[stock], b1, w + 'stored value in the ART mode preset', b0)
        n = {104: 0, 108: 1, 109: 2, 119: 3}[stock]
        for a in ((0x7E7135E0, 0x7E713658, 0x7E713676, 0x7E713694), (0x7E7135F4, 0x7E71366C, 0x7E71368A, 0x7E7136A8), (0x7E72B65B, 0x7E72B6DB, 0x7E72B6FB, 0x7E72B71B), (0x7E72B675, 0x7E72B6F5, 0x7E72B715, 0x7E72B735),
                  (0x7E250BA6, 0x7E250C3F, 0x7E250C66, 0x7E250C8D), (0x7E250F6F, 0x7E25103C, 0x7E251059, 0x7E2510AF), (0x7E997EF5, 0x7E997F41, 0x7E997F54, 0x7E997F67)):
            put(a[n] + 1, b1, w + 'stored value in the ART bracket code', b0)
codes = {e[4] for e in slots}
for c, at in ((75, (0x7E1FAA57, 0x7E1FAB23, 0x7E1FB575, 0x7E2002DB, 0x7E2002EF)), (125, (0x7E1FAA5B, 0x7E1FAB27, 0x7E1FB579, 0x7E2002DF, 0x7E2002F3))):
    if c in codes: [put(a, b'\xff', 'noise reduction and sharpness of the blurred filters: not for code %d' % c, bytes([c])) for a in at]
for val, pairs in ((102, (0, 2)), (105, (1, 3, 4))):
    if any(e[3] == val for e in slots): [put(0x7E3FC3D8 + 4 * k, struct.pack('<2H', 256, 256), 'white-balance shift %d: none' % k) for k in pairs]
if 85 in codes: put(0x7E1F5631, bytes([0xDC]) + struct.pack('<i', 0x7E1F56E6 - 0x7E1F5631) + b'\xcb', "Cross Process's scene-dependent hue: off", bytes.fromhex('a002c80b8501'))

# ---- the names, in every menu language: the entries are pointers into the language's text, so the new names are packed
# into the room the stock names leave
IDX = {'Cross Process': (66, 380), 'Diorama': (67, 379), 'Dramatic Tone': (68, 373), 'Gentle Sepia': (69, 381), 'Grainy Film': (70, 377), 'Light Tone': (71, 376), 'Pale&Light Color': (72, 375), 'Pop Art': (73, 372), 'Soft Focus': (74, 374), 'Pin Hole': (75, 378), 'Key Line': (647, 648)}
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lang
renamed = short = 0
for L in lang.langs(TEXT):
    P = lambda i: struct.unpack_from('<I', TEXT, L[0] + 4 * i)[0] - L[2]
    allp = {}
    for i in range(L[1]): allp.setdefault(P(i), []).append(i)
    ext, items = [], []
    for i, name, stock, val, c, f in slots:
        a, b = IDX[name]
        for j in (a, b):
            q = P(j); x = lang.st(TEXT, q)
            if len(allp[q]) == 1: ext.append((q, 2 * len(x) + 2))
        x = lang.st(TEXT, P(b)); mk = re.search('@A0[0-9A-F]{2}@', x); assert mk, (hex(L[0]), x)
        items.append((a, b, mk.group(0), x.startswith(mk.group(0)), f['name']))
    ext.sort(); runs = []
    for q, n in ext:
        if runs and runs[-1][0] + runs[-1][1] == q: runs[-1][1] += n
        else: runs.append([q, n])
    def fit(names):
        free = [list(r) for r in runs]; out = []; ptr = {}
        st = []
        for (a, b, mk, first, _), n in zip(items, names):
            st += [(mk + n, [(b, 0), (a, len(mk))])] if first else [(n + mk, [(b, 0)]), (n, [(a, 0)])]
        for x, who in sorted(st, key=lambda y: -len(y[0])):
            z = 2 * len(x) + 2; r = min((r for r in free if r[1] >= z), key=lambda r: r[1], default=None)
            if r is None: return None
            out.append((r[0], x)); [ptr.__setitem__(i, r[0] + 2 * k) for i, k in who]; r[0] += z; r[1] -= z
        return out, ptr
    names = [x[4] for x in items]; got = fit(names)
    order = sorted(range(len(names)), key=lambda k: -len(names[k])); cut = False
    while got is None and order:
        k = order.pop(0); n = SHORT.get(names[k]); 
        if n: names[k] = n; cut = True; got = fit(names)
    assert got, 'no room for the names in the text at %#x' % L[0]
    for q, n in runs: t[q:q + n] = bytes(n)
    for q, x in got[0]: t[q:q + 2 * len(x)] = x.encode('utf-16-le')
    for i, q in got[1].items(): struct.pack_into('<I', t, L[0] + 4 * i, q + L[2])
    renamed += 1; short += cut

# ---- the spec
ops = []
for blk, old, new in ((0, STOCK, m), (1, TEXT, t)):
    i, n = 0, len(old); 
    import numpy as np
    diff = np.flatnonzero(np.frombuffer(old, 'u1') != np.frombuffer(bytes(new), 'u1'))
    if not len(diff): continue
    for g in np.split(diff, np.flatnonzero(np.diff(diff) > 8) + 1):
        a, b = int(g[0]), int(g[-1]) + 1; op = {'type': 'bytes', 'block': blk, 'offset': '0x%X' % a, 'expect': old[a:b].hex(), 'new': bytes(new[a:b]).hex()}
        if blk == 0: op['_addr'] = '0x%08X' % (BASE + a); op['_note'] = '; '.join(dict.fromkeys(w for x, l, w in notes if x < BASE + b and x + l > BASE + a))[:300]
        ops.append(op)
json.dump({'name': 'stylus1-films', 'description': 'Film simulations in the art filters: ' + ', '.join('ART%d %s' % (e[0] + 1, e[5]['name']) for e in slots) + '. Film data from EPM2Mod (data/films).',
           'base_sha256': SHA, 'ops': ops, '_films': {str(e[4]): {'art': e[0] + 1, 'value': e[3], 'film': e[5]['id']} for e in slots}, '_symbols': {k: '0x%08X' % v for k, v in sym.items()}}, open(o.out, 'w'), indent=1)
print('%d films, %d ops, %d bytes changed in the main block; code and tables %d of %d B; names in %d languages (%d with shorter ones)' % (len(slots), len(ops), sum(a != b for a, b in zip(STOCK, m)), len(body), BODY[1] - BODY[0], renamed, short))
