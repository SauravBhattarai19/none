"""The whole market as sessions x shares tables, and every theory's state on every timeframe."""
import os
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from . import bars, brokers, paths, theories
from .clean import OPEN_OK
from .rules import gains_tax, price_limit_series, rules, side_cost_series

WORKERS = int(os.environ.get("NEPSE_WORKERS", "24"))
KEEP = ("near_high", "mom", "r1m", "r3m", "r6m", "r12m", "rs", "vol", "adx", "cmf", "vol_ratio", "tight", "res_line", "sup_line", "swing_high", "swing_low", "cloud_top")


@dataclass
class Market:
    cal: pd.DatetimeIndex
    syms: list
    sector: dict
    px: dict                                       # c, vwap, tr, tr_vwap, t, h, l ... sessions x shares
    elig: pd.DataFrame
    index: pd.DataFrame
    states: dict = field(default_factory=dict)     # tf -> theory -> DataFrame (periods x shares)
    extras: dict = field(default_factory=dict)     # tf -> name -> DataFrame
    pats: dict = field(default_factory=dict)       # tf -> symbol -> patterns found
    periods: dict = field(default_factory=dict)    # tf -> period keys
    view: dict = field(default_factory=dict)       # tf -> for each session, position of the last finished period


def load(until=None, kinds=("equity",)):
    d = pd.read_parquet(paths.CLEAN / "daily.parquet")
    idx = pd.read_parquet(paths.INDEX / "12.parquet")
    idx["date"] = pd.to_datetime(idx["date"])
    idx = idx.drop_duplicates("date").set_index("date").sort_index()
    if until is not None:
        d, idx = d[d["date"] <= until], idx[idx.index <= until]
    cal = pd.DatetimeIndex(np.sort(d["date"].unique()))
    d = d[d["kind"].isin(kinds)]
    n = d.groupby("symbol")["date"].transform("size")
    d = d[n >= 30]
    syms = sorted(d["symbol"].unique())
    px = {k: d.pivot(index="date", columns="symbol", values=k).reindex(index=cal, columns=syms) for k in ("o", "h", "l", "c", "v", "t", "vwap", "tr", "tr_vwap", "eff", "div")}
    a = rules()["assumptions"]
    turnover = px["t"].fillna(0)
    days = px["c"].notna()
    elig = (turnover.rolling(60, min_periods=60).median() >= a["trade_value"] / a["max_share_of_turnover"]) \
        & (days.rolling(60, min_periods=60).mean() >= a["min_traded_days"]) & days
    m = Market(cal, syms, d.groupby("symbol")["sector"].last().to_dict(), px, elig, idx.reindex(cal))
    m.long = d[["symbol", "date", "o", "h", "l", "c", "v", "t"]]
    return m


def _one(args):
    sym, df, tfs = args
    out = {}
    df = df.set_index("date")
    for tf in tfs:
        b = bars.resample(df, tf)
        S, X = theories.per_share(b, tf)
        key = bars.period_key(b.index, tf)
        out[tf] = (pd.DataFrame(S, index=key), pd.DataFrame({k: X[k] for k in KEEP if k in X}, index=key),
                   [(p[0], *(key[i] for i in p[1:4]), p[4]) for p in X.get("patterns", [])])
    return sym, out


def compute(m, tfs=bars.TIMEFRAMES, workers=WORKERS):
    jobs = [(s, g.drop(columns="symbol"), tfs) for s, g in m.long.groupby("symbol")]
    if workers > 1:
        with ProcessPoolExecutor(workers) as ex:
            res = dict(ex.map(_one, jobs, chunksize=4))
    else:
        res = dict(map(_one, jobs))
    y12 = m.px["div"].fillna(0).rolling(230, min_periods=1).sum()
    cube = brokers.cube(m.syms, m.cal) if (paths.CLEAN / "broker_daily.parquet").exists() else None
    for tf in tfs:
        key = bars.period_key(m.cal, tf)
        P = pd.DatetimeIndex(key.unique())
        pos = P.get_indexer(key)
        closed = bars.calendar_ends(m.cal, tf)
        m.periods[tf], m.view[tf] = P, np.where(closed, pos, pos - 1)
        end = pd.Series(range(len(key)), index=key).groupby(level=0).last().reindex(P).to_numpy()
        gap = {"D": 5, "W": 2, "M": 1}[tf]
        S = {k: pd.DataFrame({s: res[s][tf][0][k] for s in m.syms}).reindex(P).astype("float32").ffill(limit=gap).fillna(0).astype(bool) for k in theories.PER_SHARE}
        for k in theories.PER_SHARE:                       # no true opening prices before this day: these rules can't be judged on it
            if theories.THEORIES[k][4]:
                S[k].loc[S[k].index < OPEN_OK] = False
        X = {k: pd.DataFrame({s: res[s][tf][1][k] if k in res[s][tf][1] else np.nan for s in m.syms}).reindex(P) for k in KEEP}
        X = {k: x.astype(float).ffill(limit=gap) for k, x in X.items()}
        at_end = lambda d: d.iloc[end].set_axis(P)  # noqa: E731,B023
        elig = at_end(m.elig)
        broker = None
        if cube is not None:
            net, vol, dates, _ = cube
            broker = at_end(brokers.accumulation(net, vol, dates, m.syms, m.cal, brokers.WINDOW[tf]))
            X["accum"] = broker
        S, X = theories.cross_section(S, X, elig, m.sector, tf, at_end(y12), broker)
        m.states[tf], m.extras[tf] = S, X
        m.pats[tf] = {s: res[s][tf][2] for s in m.syms}
    return m


def daily_state(m, tf, state):
    """What was known at each session's close: the state of the last finished bar."""
    v = m.view[tf]
    a = state.to_numpy()[np.maximum(v, 0)].copy()
    a[v < 0] = False
    return a


def market_arrays(m):
    """Everything engine.simulate needs, once."""
    px, cal = m.px, m.cal
    close = px["tr"].ffill().to_numpy(float)
    vw = px["tr_vwap"].to_numpy(float)
    lim = price_limit_series(cal)[:, None] / 100
    eff, h, lo = px["eff"].to_numpy(float), px["h"].to_numpy(float), px["l"].to_numpy(float)
    locked = np.abs(h / lo - 1) < 1e-6
    traded = px["c"].notna().to_numpy()
    T = len(cal)
    last = T - 1 - traded[::-1].argmax(axis=0)
    last = np.where(last < T - 60, last, T)          # silent for 60+ sessions: gone for good
    days = cal.to_numpy().astype("datetime64[D]").astype(np.int64)
    tax_s = np.array([gains_tax(d.date(), 1) for d in cal])
    tax_l = np.array([gains_tax(d.date(), 400) for d in cal])
    return dict(px=vw, close=close, lock_up=locked & (eff >= lim - 0.005), lock_dn=locked & (eff <= -lim + 0.005),
                last=last.astype(np.int64), cost=side_cost_series(cal), tax_s=tax_s, tax_l=tax_l, days=days,
                settle=rules()["session"]["settlement_days"])
