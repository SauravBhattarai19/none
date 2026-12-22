"""Support and resistance from repeated turning points, and the volume profile."""
import numpy as np


def swings(h, l, k):
    n = len(h)
    hi = [i for i in range(k, n - k) if h[i] == h[i - k:i + k + 1].max()]
    lo = [i for i in range(k, n - k) if l[i] == l[i - k:i + k + 1].min()]
    return hi, lo


def levels(h, l, c, atr, k=5, bars=250, top=3):
    """Turning points of the last `bars`, merged when closer than one ATR. [price, touches, 'S'|'R']"""
    h, l = h[-bars:], l[-bars:]
    a = atr if np.isfinite(atr) and atr > 0 else 0.02 * c
    hi, lo = swings(h, l, k)
    pts = sorted([(h[i], i) for i in hi] + [(l[i], i) for i in lo])
    groups = []
    for p, i in pts:
        if groups and p - np.mean([x[0] for x in groups[-1]]) <= a:
            groups[-1].append((p, i))
        else:
            groups.append([(p, i)])
    out = [(float(np.mean([p for p, _ in g])), len(g), max(i for _, i in g)) for g in groups if len(g) >= 2]
    below = sorted((x for x in out if x[0] < c), key=lambda x: (-x[1], c - x[0]))[:top]
    above = sorted((x for x in out if x[0] >= c), key=lambda x: (-x[1], x[0] - c))[:top]
    return [[round(p, 2), n, "S"] for p, n, _ in below] + [[round(p, 2), n, "R"] for p, n, _ in above]


def profile(h, l, v, n, bins=24):
    h, l, v = h[-n:], l[-n:], v[-n:]
    a, b = float(l.min()), float(h.max())
    if not b > a:
        return None
    w, hist = (b - a) / bins, np.zeros(bins)
    for x, y, q in zip(l, h, v, strict=True):
        i, j = min(int((x - a) / w), bins - 1), min(int((y - a) / w), bins - 1)
        hist[i:j + 1] += q / (j - i + 1)
    m = hist.max()
    return {"lo": round(a, 2), "hi": round(b, 2), "bins": [round(float(x / m), 3) for x in hist] if m > 0 else []}
