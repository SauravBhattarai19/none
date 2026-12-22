"""Sector rotation (relative rotation graph) and returns per range, from NEPSE's own sub-indices.
RS-Ratio and RS-Momentum follow the open approximation of de Kempenaer's method:
relative strength against NEPSE, standardised over a rolling window, then its rate of change."""
import numpy as np
import pandas as pd

from . import bars, paths

INDEX_OF = {"Commercial Banks": 1, "Development Banks": 2, "Finance": 3, "Hotels & Tourism": 5, "Hydropower": 6, "Investment": 18,
            "Life Insurance": 8, "Manufacturing": 9, "Microfinance": 10, "Non-Life Insurance": 13, "Others": 14, "Trading": 17}
RANGES = {"1W": 7, "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60, "All": None}
WINDOW = {"D": 50, "W": 26, "M": 12}


def range_start(today, key):
    n = RANGES[key]
    if n is None:
        return pd.Timestamp("1900-01-01")
    return today - pd.Timedelta(days=7) if key == "1W" else today - pd.DateOffset(months=n)


def range_returns(px, today):
    """px: dates x names. Return since the last value on or before each range's start (first value for All)."""
    now = px.ffill().iloc[-1]
    out = {}
    for k in RANGES:
        s = range_start(today, k)
        past = px[px.index <= s]
        base = px.bfill().iloc[0] if k == "All" else past.ffill().iloc[-1] if len(past) else pd.Series(np.nan, index=px.columns)
        out[k] = now / base - 1
    return pd.DataFrame(out)


def sector_prices(cal):
    d = {}
    for s, i in INDEX_OF.items():
        f = paths.INDEX / f"{i}.parquet"
        if f.exists():
            x = pd.read_parquet(f)
            d[s] = pd.Series(x["close"].to_numpy(float), pd.to_datetime(x["date"])).groupby(level=0).last()
    p = pd.DataFrame(d).reindex(cal)
    return p.where(p > 0)


TRAIL = {"D": 8, "W": 6, "M": 4}         # steps drawn behind each sector


def rrg(p, bench, tf):
    key = bars.period_key(p.index, tf)
    q, b = p.groupby(key).last(), bench.groupby(key).last()
    n = WINDOW[tf]
    rs = q.div(b, axis=0)
    z = lambda x: (x - x.rolling(n, min_periods=n // 2).mean()) / x.rolling(n, min_periods=n // 2).std()  # noqa: E731
    ratio = 100 + z(rs).ewm(span=5).mean()
    mom = 100 + z(ratio.diff(max(1, n // 10))).ewm(span=3).mean()
    out = {}
    for s in q:
        t = pd.concat([ratio[s], mom[s]], axis=1).dropna().tail(TRAIL[tf])
        if len(t):
            out[s] = [[round(float(a), 3), round(float(c), 3)] for a, c in t.to_numpy()]
    return out
