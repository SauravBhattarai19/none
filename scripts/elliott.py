"""Rule-based Elliott wave counts for every share and the NEPSE index, with
their own walk-forward track record.

    python scripts/elliott.py              # today's counts + evaluation (every 5th session, ~2-4 min)
    python scripts/elliott.py --full       # evaluation on every session and a wider degree grid (HPC)
    python scripts/elliott.py --counts     # today's counts only; reuse the stored evaluation

Writes data/research/elliott.json: the walk-forward evidence (small; the HPC
job refreshes it with --full). build_site.py recomputes today's counts on every
build and joins them with this evidence for the Stock and Market pages.

How a count is made (no hindsight: a count on day t uses only prices to day t)
  1. Swings. A zigzag on closing prices: a swing ends when price reverses by
     more than a threshold from its extreme. The threshold scales with the
     share's own volatility (the median absolute 20-session move over the
     previous 500 sessions) times a degree multiplier: minor, intermediate,
     primary (DEGREES). A swing is only known once the reversal has happened;
     the newest swing is still "live" and may extend.
  2. Patterns. The last swings are matched against an impulse (waves 1-5) and
     an impulse followed by a correction (A-B-C), up or down, ending in the
     live swing. Hard rules (Frost & Prechter) must hold:
       wave 2 never retraces all of wave 1
       wave 3 is never the shortest of 1, 3 and 5
       wave 4 never enters wave 1's price territory
       waves 3 and 5 go beyond the ends of waves 1 and 3
       wave B of a zigzag never goes beyond the start of A
     Guidelines score the survivors: Fibonacci ratios (wave 2 retraces 50-62%
     of 1, wave 3 = 1.618 x wave 1, wave 4 retraces 24-38% of 3, wave 5 = wave
     1, C = A ...), alternation of waves 2 and 4, and how much of the recent
     price path the pattern explains. The best count per degree is kept, with
     a runner-up as the alternate.
  3. What it implies. Each state (e.g. "wave 3 up in progress") comes with a
     price target, an invalidation level and a bias (+1 up, -1 down).

Walk-forward evaluation: the same counting runs on past days (every 5th
session from 2014, or every session with --full); for each state we record
the share's return from the next open over the next 20 and 60 sessions minus
the average of all evaluated shares that day, and whether the target was
reached before the invalidation level within 120 sessions. The site shows
those numbers next to every count. Elliott counts are subjective and the
evidence for them is weak in general: judge this one by its table.
"""
import argparse
import datetime as dt
import json
import math
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from securities import EQUITY, load_companies  # noqa: E402
from stock_features import adjusted_ohlcv  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
INDEX_PATH = ROOT / "data" / "nepse-index.csv"
OUT_PATH = ROOT / "data" / "research" / "elliott.json"

DEGREES = (("minor", 1.0), ("intermediate", 1.6), ("primary", 2.6))   # name, volatility multiplier
FULL_GRID = (0.8, 1.0, 1.3, 1.6, 2.0, 2.6, 3.3)                         # --full: robustness of the multipliers
VOL_WINDOW, VOL_H, VOL_MIN = 500, 20, 120   # sessions for the volatility scale; 20-session moves; minimum history
EVAL_FROM = "2014-01-01"
SPLIT = "2021-01-01"          # the evaluation is also shown for before / from this date
HORIZONS = (20, 60)
TARGET_WINDOW = 120           # sessions allowed for "target before invalidation"
MIN_SESSIONS = 300            # shares with less history get no count
KEEP_PIVOTS = 9               # swings considered when matching patterns
SHOW_PIVOTS = 10              # swings stored per degree for the chart

FIB = {   # guideline ratios, scored by closeness in log terms
    "w2": (0.5, 0.618, 0.382, 0.786),
    "w3": (1.618, 2.618, 1.0, 1.272),
    "w4": (0.382, 0.236, 0.5),
    "w5": (1.0, 0.618, 1.618),
    "b": (0.5, 0.618, 0.382, 0.786),
    "c": (1.0, 1.618, 0.618),
}
TOL = 0.25
LOG_SCALE = True   # measure legs on log prices (see count())

# state -> (label, bias); bias is the direction the count expects next (relative to the impulse direction d)
STATES = {
    2: ("wave 2", +1),          # a pullback inside a new trend: wave 3 should follow
    3: ("wave 3", +1),
    4: ("wave 4", +1),          # one more leg (wave 5) expected
    5: ("wave 5", 0),           # late: the trend is near its end
    6: ("wave A", -1),          # five waves done: a correction is under way
    7: ("wave B", -1),          # a counter-rally inside the correction: C should follow
    8: ("wave C", 0),           # the correction's last leg: the next trend should start after it
}


# ------------------------------------------------------------------ swings
def vol_scale(x: np.ndarray) -> np.ndarray:
    """Median |20-session log move| over the previous VOL_WINDOW sessions (NaN before VOL_MIN)."""
    r = np.abs(pd.Series(x).diff(VOL_H))
    return r.rolling(VOL_WINDOW, min_periods=VOL_MIN).median().to_numpy()


def zigzag(x: np.ndarray, thr: np.ndarray):
    """Swing points of log prices x with a per-session threshold thr.

    Returns arrays (at, known, kind): the session of each turning point, the
    session it became known (the reversal reached the threshold) and +1 for a
    high, -1 for a low.
    """
    at, known, kind = [], [], []
    n = len(x)
    i0 = 0
    while i0 < n and not np.isfinite(thr[i0]):
        i0 += 1
    if i0 >= n:
        return np.array(at, int), np.array(known, int), np.array(kind, int)
    d = 0
    hi = lo = ext = i0
    for i in range(i0 + 1, n):
        v, t = x[i], thr[i]
        if d == 0:
            if v > x[hi]:
                hi = i
            if v < x[lo]:
                lo = i
            if v - x[lo] >= t and lo < i:
                at.append(lo); known.append(i); kind.append(-1); d = 1; ext = i
            elif x[hi] - v >= t and hi < i:
                at.append(hi); known.append(i); kind.append(1); d = -1; ext = i
        elif d == 1:
            if v >= x[ext]:
                ext = i
            elif x[ext] - v >= t:
                at.append(ext); known.append(i); kind.append(1); d = -1; ext = i
        else:
            if v <= x[ext]:
                ext = i
            elif v - x[ext] >= t:
                at.append(ext); known.append(i); kind.append(-1); d = 1; ext = i
    return np.array(at, int), np.array(known, int), np.array(kind, int)


def swings_at(t, x, at, known, kind):
    """The swing points known on day t, plus the live extreme since the last one."""
    k = np.searchsorted(known, t, side="right")
    if k == 0:
        return None
    idx = list(at[max(0, k - KEEP_PIVOTS):k])
    last, lk = at[k - 1], kind[k - 1]
    seg = x[last:t + 1]
    live = last + (int(np.argmin(seg)) if lk == 1 else int(np.argmax(seg)))
    if live == last:
        return None
    idx.append(live)
    return idx


# ------------------------------------------------------------------ patterns
def fit(r, targets):
    if not (r > 0 and math.isfinite(r)):
        return 0.0
    return max(math.exp(-(math.log(r / q) / TOL) ** 2) for q in targets)


def readings(p, cur):
    """Every legal reading of price points p (arithmetic, alternating highs and
    lows, the last one live) given today's price `cur`, best first. A reading is
    a dict: n = wave in progress (2..8, see STATES), d = impulse direction,
    s = position in p where wave 1 starts, score, label, bias, tgt, inv."""
    out = []
    m = len(p)
    for n in range(2, 9):
        s = m - 1 - n
        if s < 0:
            break
        q = p[s:]
        d = 1 if q[1] > q[0] else -1
        y = [d * v for v in q]   # direction-normalised: the impulse goes up
        w = [y[k + 1] - y[k] for k in range(n)]      # leg lengths; odd legs of the impulse are > 0
        # hard rules on whatever is visible
        if y[2] <= y[0]:
            continue                                  # wave 2 beyond the start of 1
        if n >= 4 and y[3] <= y[1]:
            continue                                  # wave 3 must pass wave 1's end
        if n >= 4 and y[4] <= y[1]:
            continue                                  # wave 4 overlaps wave 1
        if n == 4 and w[2] < w[0] * 0.618:
            continue                                  # wave 3 too short to stay legal
        if n >= 5:
            w1, w3, w5 = w[0], w[2], w[4]
            if n >= 6 and (y[5] <= y[3] or (w3 < w1 and w3 < w5)):
                continue                              # wave 5 must pass 3; 3 never the shortest
            if n == 5 and w3 < w1 and w5 >= w3:
                continue                              # a live wave 5 longer than a short wave 3
        if n >= 7 and y[7] >= y[5]:
            continue                                  # B beyond the start of A (zigzag)
        sc = [fit(-w[1] / w[0], FIB["w2"])]
        if n >= 4:
            sc.append(fit(w[2] / w[0], FIB["w3"]))
            sc.append(fit(-w[3] / w[2], FIB["w4"]))
            r2, r4 = -w[1] / w[0], -w[3] / w[2]
            sc.append(0.5 + 0.5 * min(1.0, abs(math.log(r2 / r4)) / 0.5))   # alternation of 2 and 4
        if n >= 6:
            sc.append(fit(w[4] / w[0], FIB["w5"]))
        if n >= 8:
            sc.append(fit(w[6] / -w[5], FIB["b"]))
        r = implications(q, n, d, cur)
        if r is None:
            continue                                  # today's price already broke the count
        r.update(score=(sum(sc) / len(sc)) * (0.4 + 0.1 * n), n=n, d=d, s=s)   # longer explanations preferred
        out.append(r)
    out.sort(key=lambda r: -r["score"])
    return out


def implications(q, n, d, cur):
    """Target, invalidation and bias of state n for the pattern's points q, or
    None when today's price is already beyond the invalidation level."""
    L = lambda k: q[k + 1] - q[k]  # noqa: E731  (signed leg length)
    way = d if n <= 5 else -d      # direction of the move the count expects next
    if n == 2:
        tgts, inv = [q[2] + 1.618 * L(0), q[2] + 2.618 * L(0)], q[0]       # wave 3 = 1.618 (2.618) x wave 1
    elif n == 3:
        tgts, inv = [q[2] + 1.618 * L(0), q[2] + 2.618 * L(0)], q[2]
    elif n == 4:
        tgts, inv = [q[4] + L(0), q[4] + 1.618 * L(0)], q[1]                # wave 5 = wave 1 (1.618 x)
    elif n == 5:
        tgts, inv = [q[4] + L(0), q[4] + 1.618 * L(0)], q[4]
    elif n == 6:
        tgts, inv = [q[5] - 0.382 * (q[5] - q[0]), q[5] - 0.618 * (q[5] - q[0])], q[5]   # A/B/C retrace 38% (62%)
    elif n == 7:
        tgts, inv = [q[7] - (q[5] - q[6]), q[7] - 1.618 * (q[5] - q[6])], q[5]          # C = A (1.618 x A) from B
    else:
        tgts, inv = [q[7] - (q[5] - q[6]), q[7] - 1.618 * (q[5] - q[6])], q[5]
    if (cur - inv) * way < 0:
        return None
    tgt = next((v for v in tgts if (v - cur) * way > 0), None)   # the first target not yet reached
    label, b = STATES[n]
    return {"label": label, "bias": b * d, "tgt": tgt, "inv": inv, "way": way}


def count(t, x, px, piv):
    """The best and runner-up counts on day t for one degree: (best, alt, swing indexes) or None."""
    idx = swings_at(t, x, *piv)
    if idx is None or len(idx) < 3:
        return None
    if LOG_SCALE:      # waves measured in % terms: a fall and a rise of the same % count the same
        rs = readings([float(x[i]) for i in idx], float(x[t]))
        for r in rs:
            r["inv"] = math.exp(r["inv"])
            r["tgt"] = None if r["tgt"] is None else math.exp(r["tgt"])
    else:
        rs = readings([float(px[i]) for i in idx], float(px[t]))
    if not rs:
        return None
    alt = next((r for r in rs[1:] if r["n"] != rs[0]["n"] or r["d"] != rs[0]["d"]), None)
    return rs[0], alt, idx


# ------------------------------------------------------------------ data
def load():
    out = {}
    for symbol, kind, df in load_companies():
        if kind != EQUITY:
            continue
        a = adjusted_ohlcv(df)
        if len(a) >= MIN_SESSIONS:
            out[symbol] = a[["date", "o", "c"]]
    ix = pd.read_csv(INDEX_PATH).drop_duplicates("published_date", keep="last").sort_values("published_date")
    ix = pd.DataFrame({"date": ix["published_date"].astype(str), "o": pd.to_numeric(ix["open"], errors="coerce"),
                       "c": pd.to_numeric(ix["close"], errors="coerce")})
    ix = ix[ix["c"] > 0].reset_index(drop=True)
    ix["o"] = ix["o"].where(ix["o"] > 0, ix["c"])
    out["NEPSE"] = ix
    return out


# ------------------------------------------------------------------ evaluation
def evaluate_symbol(args):
    """Walk-forward samples for one symbol: one row per (degree, day) with a count."""
    sym, a, mults, step = args
    c, o = a["c"].to_numpy(float), a["o"].to_numpy(float)
    dates = a["date"].to_numpy()
    x = np.log(c)
    scale = vol_scale(x)
    n = len(c)
    start = int(np.searchsorted(dates, EVAL_FROM))
    rows = []
    for mult in mults:
        piv = zigzag(x, scale * mult)
        for t in range(max(start, VOL_MIN), n - 1, step):
            got = count(t, x, c, piv)
            if got is None:
                continue
            r = got[0]
            e = o[t + 1]
            fw = [c[min(t + h, n - 1)] / e - 1 if t + h < n else np.nan for h in HORIZONS]
            hit = np.nan
            if r["tgt"] is not None and t + 1 < n:
                fut = c[t + 1:t + 1 + TARGET_WINDOW]
                up = r["way"] > 0
                th = np.nonzero(fut >= r["tgt"] if up else fut <= r["tgt"])[0]
                ih = np.nonzero(fut <= r["inv"] if up else fut >= r["inv"])[0]
                ft, fi = (th[0] if len(th) else 10**9), (ih[0] if len(ih) else 10**9)
                if min(ft, fi) < 10**9:
                    hit = float(ft < fi)
                elif len(fut) == TARGET_WINDOW:
                    hit = 0.0     # neither within the window: the target was not reached
            rows.append((sym, mult, dates[t], r["n"], r["d"], r["bias"], r["score"], *fw, hit))
    return rows


def evaluate(data, mults, step, workers):
    jobs = [(s, a, mults, step) for s, a in data.items()]
    rows = []
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for part in ex.map(evaluate_symbol, jobs, chunksize=4):
            rows.extend(part)
    cols = ["sym", "mult", "date", "n", "d", "bias", "score"] + [f"r{h}" for h in HORIZONS] + ["hit"]
    E = pd.DataFrame(rows, columns=cols)
    shares = E[E["sym"] != "NEPSE"].copy()
    for h in HORIZONS:   # excess over all evaluated shares that day (same degree)
        shares[f"x{h}"] = shares[f"r{h}"] - shares.groupby(["mult", "date"])[f"r{h}"].transform("mean")
    return shares, E[E["sym"] == "NEPSE"].copy()


def summarize(S, mults_named):
    """Evidence per degree and state: n, average excess return, % beating the
    average, % target before invalidation; for all years and both halves."""
    out = {}
    def block(g):
        res = {"n": int(len(g))}
        for h in HORIZONS:
            v = g[f"x{h}"].dropna()
            res[f"x{h}"] = round(100 * float(v.mean()), 2) if len(v) >= 30 else None
            res[f"up{h}"] = round(100 * float((v > 0).mean()), 1) if len(v) >= 30 else None
        hv = g["hit"].dropna()
        res["hit"] = round(100 * float(hv.mean()), 1) if len(hv) >= 30 else None
        return res
    for name, mult in mults_named:
        G = S[S["mult"] == mult]
        deg = {}
        for n in STATES:
            for d in (1, -1):
                g = G[(G["n"] == n) & (G["d"] == d)]
                key = f"{n}{'u' if d > 0 else 'd'}"
                deg[key] = {"all": block(g), "early": block(g[g["date"] < SPLIT]), "late": block(g[g["date"] >= SPLIT])}
        # does the bias work at all? average excess when the count says up vs down
        bias = {}
        for b in (1, 0, -1):
            g = G[G["bias"] == b]
            bias[str(b)] = {"all": block(g), "early": block(g[g["date"] < SPLIT]), "late": block(g[g["date"] >= SPLIT])}
        out[name] = {"mult": mult, "states": deg, "bias": bias}
    return out


def summarize_index(N, mults_named):
    """The NEPSE index's own record per degree and state (raw returns: there is
    nothing to compare it with). Few samples: shown with their count."""
    out = {}
    for name, mult in mults_named:
        G = N[N["mult"] == mult]
        deg = {}
        for (n, d), g in G.groupby(["n", "d"]):
            r60, hv = g["r60"].dropna(), g["hit"].dropna()
            deg[f"{n}{'u' if d > 0 else 'd'}"] = {
                "n": int(len(g)),
                "r60": round(100 * float(r60.mean()), 2) if len(r60) >= 10 else None,
                "hit": round(100 * float(hv.mean()), 1) if len(hv) >= 10 else None,
            }
        out[name] = deg
    return out


def grid_summary(S):
    """--full: excess of 'count says up' minus 'count says down', per multiplier and half."""
    res = []
    for mult, G in S.groupby("mult"):
        row = {"mult": mult}
        for part, g in (("early", G[G["date"] < SPLIT]), ("late", G[G["date"] >= SPLIT])):
            up, dn = g[g["bias"] > 0]["x60"].dropna(), g[g["bias"] < 0]["x60"].dropna()
            row[part] = round(100 * float(up.mean() - dn.mean()), 2) if len(up) > 30 and len(dn) > 30 else None
        res.append(row)
    return res


# ------------------------------------------------------------------ today's counts
def today_counts(data, mults_named):
    names = ["0", "1", "2", "3", "4", "5", "A", "B", "C"]
    st = lambda r: f"{r['n']}{'u' if r['d'] > 0 else 'd'}"  # noqa: E731
    out = {}
    for sym, a in data.items():
        c = a["c"].to_numpy(float)
        dates = a["date"].to_numpy()
        x = np.log(c)
        scale = vol_scale(x)
        t = len(c) - 1
        degs = {}
        for name, mult in mults_named:
            got = count(t, x, c, zigzag(x, scale * mult))
            if got is None:
                continue
            r, alt, idx = got
            labels = [""] * len(idx)
            for k in range(r["n"] + 1):
                labels[r["s"] + k] = names[k]
            keep = slice(max(0, len(idx) - SHOW_PIVOTS), len(idx))
            degs[name] = {
                "state": st(r), "label": r["label"], "dir": r["d"], "bias": r["bias"], "score": round(r["score"], 3),
                "target": None if r["tgt"] is None else round(r["tgt"], 2),
                "invalid": round(r["inv"], 2),
                "pts": [[str(dates[i]), round(float(c[i]), 2), lab] for i, lab in zip(idx[keep], labels[keep])],
                "alt": None if alt is None else {"state": st(alt), "label": alt["label"], "bias": alt["bias"],
                                                 "score": round(alt["score"], 3),
                                                 "target": None if alt["tgt"] is None else round(alt["tgt"], 2),
                                                 "invalid": round(alt["inv"], 2)},
            }
        if degs:
            out[sym] = {"last": str(dates[t]), "close": round(float(c[t]), 2), "deg": degs}
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--full", action="store_true", help="evaluate every session and a wider grid of degrees (slow)")
    ap.add_argument("--counts", action="store_true", help="print today's counts only; keep the stored evaluation")
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 2)
    ap.add_argument("--out", type=Path, default=OUT_PATH)
    args = ap.parse_args()
    t0 = time.time()
    data = load()
    payload = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "as_of": max(str(a["date"].iloc[-1]) for a in data.values()),
        "degrees": [{"name": n, "mult": m} for n, m in DEGREES],
        "states": {f"{n}{s}": f"{lab} {'up' if (s == 'u') else 'down'}" for n, (lab, _) in STATES.items() for s in "ud"},
        "horizons": list(HORIZONS), "target_window": TARGET_WINDOW, "split": SPLIT, "eval_from": EVAL_FROM,
    }
    counts = today_counts(data, DEGREES)
    print(f"counts for {len(counts)} series in {time.time() - t0:.0f}s")
    for name, _ in DEGREES:
        c = counts.get("NEPSE", {}).get("deg", {}).get(name)
        if c:
            print(f"  NEPSE {name:12s} {payload['states'][c['state']]:14s} target {c['target']}  invalid {c['invalid']}")
    if args.counts:
        return
    mults = sorted(set([m for _, m in DEGREES] + (list(FULL_GRID) if args.full else [])))
    step = 1 if args.full else 5
    S, N = evaluate(data, mults, step, args.workers)
    payload["evidence"] = summarize(S, DEGREES)
    payload["evidence_index"] = summarize_index(N, DEGREES)
    payload["evaluated"] = {"samples": int(len(S)), "step": step, "full": args.full,
                            "at": payload["generated"], "data_to": payload["as_of"]}
    if args.full:
        payload["grid"] = grid_summary(S)
    print(f"evaluation: {len(S):,} share-days (+{len(N):,} index) in {time.time() - t0:.0f}s")
    for name, mult in DEGREES:
        b = payload["evidence"][name]["bias"]
        print(f"  {name:12s} x60 excess  up-bias {b['1']['all']['x60']}  down-bias {b['-1']['all']['x60']}  "
              f"(2014-20: {b['1']['early']['x60']} / {b['-1']['early']['x60']}, 2021-: {b['1']['late']['x60']} / {b['-1']['late']['x60']})")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, separators=(",", ":")))
    print(f"wrote {args.out} ({args.out.stat().st_size / 1e3:.0f} kB) in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
