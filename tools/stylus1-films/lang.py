"""The menu texts of the text block: per language a table of pointers and the UTF-16 texts before it."""
import numpy as np
def st(d, o):
    e = o
    while d[e:e + 2] != b'\0\0': e += 2
    return d[o:e].decode('utf-16-le', 'replace')
def langs(d):
    """[(table offset, entries, pointer minus offset, share of pointers that start a text)] for each language."""
    n = len(d) // 4; out = []; v = np.frombuffer(d[:4 * n], '<u4'); ok = (v >= 0xBFF20000) & (v < 0xBFF60000)
    e = np.flatnonzero(np.diff(np.concatenate(([0], ok.astype(int), [0]))))
    for s, t in zip(e[::2], e[1::2]):
        if t - s < 1000: continue
        w = v[s:t].astype(np.int64); top = int(w.max()); o = int(s) * 4; cand = []; x = o - 2
        while len(cand) < 12 and x > o - 0x800:
            if d[x - 2:x] == b'\0\0' and d[x:x + 2] != b'\0\0': cand.append(x)
            x -= 2
        hit = lambda dl: sum(d[int(p) - dl - 2:int(p) - dl] == b'\0\0' for p in w[::7])
        dl = max((top - c for c in cand), key=hit); out.append((o, int(t - s), dl, hit(dl) / len(w[::7])))
    return out
