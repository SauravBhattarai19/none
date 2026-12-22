"""Machine-learning ranking of shares (LightGBM LambdaRank), walk-forward.

Every week the model orders the liquid shares by their expected return over the next
20 sessions. It is refitted every January and July on data whose outcomes were already
known (25-session gap). It holds the top fifth through the same engine as every theory,
and it reaches the dashboard's signals only if it beats NEPSE, the basket AND plain
12-month momentum after costs, in both halves.
"""
import numpy as np
import pandas as pd

from .engine import stats
from .theories import PER_SHARE, THEORIES, top_fifth

HORIZON, GAP, STEP = 20, 25, 5
SEEDS = 5


def features(m):
    """Weekly rows (every 5th session): within-date ranks of each reading, so no price level leaks in."""
    X, S = m.extras["D"], m.states["D"]
    rows = np.arange(len(m.cal))[::-1][::STEP][::-1]
    cols = {k: X[k] for k in ("near_high", "mom", "r1m", "r3m", "r6m", "r12m", "rs", "vol", "adx", "cmf", "vol_ratio")}
    t = m.px["t"].fillna(0)
    cols["size"] = t.rolling(60).mean()
    cols["turn"] = t.rolling(10).mean() / t.rolling(60).mean()
    cols["yield"] = m.px["div"].fillna(0).rolling(230, min_periods=1).sum()
    for fam in ("Trend", "Momentum", "Volume", "Pattern", "Reversal", "Smart money"):
        cols["n_" + fam] = sum(S[k].astype(float) for k in PER_SHARE if THEORIES[k][1] == fam)
    sec = X["sector_lead"]
    cols["sector"] = pd.DataFrame({c: sec[m.sector[c]] if m.sector[c] in sec else np.nan for c in m.syms}, index=m.cal)
    elig = m.elig.to_numpy(bool)[rows]
    ent = m.px["tr_vwap"].bfill(limit=3).shift(-1).to_numpy(float)
    fwd = np.full(ent.shape, np.nan)
    fwd[:-HORIZON - 1] = m.px["tr"].ffill().to_numpy(float)[HORIZON + 1:] / ent[:-HORIZON - 1] - 1
    F = {k: v.where(m.elig).iloc[rows].rank(axis=1, pct=True).to_numpy() for k, v in cols.items()}
    i, j = np.nonzero(elig)
    d = pd.DataFrame({k: v[i, j] for k, v in F.items()})
    c = m.index["close"].ffill()
    mk = pd.DataFrame({"m_trend": c / c.rolling(200).mean() - 1, "m_month": c / c.shift(20) - 1}).to_numpy()[rows]
    d["m_trend"], d["m_month"] = mk[i, 0], mk[i, 1]
    d["row"], d["col"], d["fwd"] = rows[i], j, fwd[rows][i, j]
    return d, [c for c in d.columns if c not in ("row", "col", "fwd")]


def walk_forward(m, first_train_years=3, threads=8, start=None):
    import lightgbm as lgb
    d, cols = features(m)
    d["grade"] = (d.groupby("row")["fwd"].rank(pct=True) * 5).clip(upper=4.999)
    start = start or m.cal.searchsorted(pd.Timestamp(m.cal[d["row"].min()].year + first_train_years, 1, 1))
    cuts = [k for k in range(start, len(m.cal)) if m.cal[k].month in (1, 7) and (k == start or m.cal[k - 1].month != m.cal[k].month)]
    d["score"] = np.nan
    gain = np.zeros(len(cols))
    for a, b in zip(cuts, cuts[1:] + [len(m.cal)], strict=True):
        tr = d[(d["row"] < a - GAP) & d["fwd"].notna()]
        te = d["row"].between(a, b - 1)
        if len(tr) < 2000 or not te.any():
            continue
        g = tr.groupby("row", sort=False).size().to_numpy()
        p = 0
        for seed in range(SEEDS):
            r = lgb.LGBMRanker(n_estimators=200, learning_rate=0.03, num_leaves=15, min_child_samples=100, subsample=0.7, subsample_freq=1,
                               colsample_bytree=0.6, reg_lambda=5.0, random_state=seed, n_jobs=threads, verbose=-1)
            r.fit(tr[cols], tr["grade"].astype(int), group=g)
            p = p + r.predict(d.loc[te, cols])
            gain += r.booster_.feature_importance("gain")
        d.loc[te, "score"] = p
    s = np.full((len(m.cal), len(m.syms)), np.nan)
    ok = d["score"].notna()
    s[d.loc[ok, "row"], d.loc[ok, "col"]] = d.loc[ok].groupby("row")["score"].rank(pct=True)
    score = pd.DataFrame(s, index=m.cal, columns=m.syms).ffill(limit=STEP - 1)
    ic = d[ok & d["fwd"].notna()].groupby("row")[["score", "fwd"]].corr(method="spearman").iloc[0::2, 1]
    return score, {"ic": float(ic.mean()), "ic_positive": float((ic > 0).mean()), "weeks": int(len(ic)),
                   "importance": dict(sorted(zip(cols, (gain / gain.sum()).round(4).tolist(), strict=True), key=lambda x: -x[1]))}


def judge(m, A, score, refs, run, trade_stats):
    """Compare with NEPSE, the basket and 12-month momentum over the years the model was live."""
    st = top_fifth(score, m.elig & score.notna())
    ret, inv, tr = run(m, A, st.to_numpy(bool))
    k = int(np.argmax(inv > 0))
    mid = k + (len(ret) - k) // 2
    out = {"from": str(m.cal[k].date()), "trades": trade_stats(tr, m.cal)}
    for n, r in {"model": ret, **refs}.items():
        out[n] = {"all": stats(r[k:]), "halves": [stats(r[k:mid]).get("cagr"), stats(r[mid:]).get("cagr")]}
    me = out["model"]
    out["passes"] = all(me["all"]["cagr"] > out[n]["all"]["cagr"] and all(x > y for x, y in zip(me["halves"], out[n]["halves"], strict=True)) for n in refs)
    return out, ret, st
