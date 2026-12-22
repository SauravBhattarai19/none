"""Broker activity from the floorsheet: who is net buying, and how concentrated it is.
The floorsheet names brokers, not investors: accumulation here is an inference."""
import duckdb
import numpy as np
import pandas as pd

from . import paths

WINDOW = {"D": 20, "W": 40, "M": 60}      # sessions of net buying behind each timeframe's reading


def aggregate():
    """clean/broker_daily.parquet: date, symbol, broker, bought, sold (shares), buy_amt, sell_amt. Only new days are added."""
    out = paths.CLEAN / "broker_daily.parquet"
    have = set()
    con = duckdb.connect()
    if out.exists():
        have = {str(x[0])[:10] for x in con.sql(f"select distinct date from '{out}'").fetchall()}
    files = [str(f) for f in sorted(paths.FLOOR.glob("*.parquet")) if f.stem not in have]
    if not files:
        return
    new = con.execute("""
        with t as (select strptime(regexp_extract(filename, '(\\d{4}-\\d{2}-\\d{2})', 1), '%Y-%m-%d')::date as date, * from read_parquet($1, filename=true)),
        s as (select date, symbol, buyer as broker, qty as b, 0 as s, amount as ba, 0 as sa from t
              union all select date, symbol, seller, 0, qty, 0, amount from t)
        select date, symbol, broker, sum(b)::double as bought, sum(s)::double as sold, sum(ba)::double as buy_amt, sum(sa)::double as sell_amt
        from s where broker is not null group by all""", [files]).df()
    if out.exists():
        new = pd.concat([pd.read_parquet(out), new], ignore_index=True)
    new["date"] = pd.to_datetime(new["date"])
    from .backfill import write_parquet
    write_parquet(new.sort_values(["date", "symbol", "broker"]), out)


def cube(symbols, calendar):
    """net[date, symbol, broker] in shares, volume[date, symbol], broker numbers."""
    b = pd.read_parquet(paths.CLEAN / "broker_daily.parquet")
    b = b[b["symbol"].isin(symbols)]
    dates = calendar[calendar >= b["date"].min()]
    brokers = np.sort(b["broker"].unique())
    di, si = {d: i for i, d in enumerate(dates)}, {s: i for i, s in enumerate(symbols)}
    b = b[b["date"].isin(di)]
    idx = b["date"].map(di).to_numpy(), b["symbol"].map(si).to_numpy(), np.searchsorted(brokers, b["broker"])
    net = np.zeros((len(dates), len(symbols), len(brokers)), np.float32)
    net[idx] = (b["bought"] - b["sold"]).to_numpy()
    vol = np.zeros((len(dates), len(symbols)))
    np.add.at(vol, idx[:2], b["bought"].to_numpy())
    return net, vol, dates, brokers


def accumulation(net, vol, dates, symbols, calendar, window):
    """(top-5 net buyers' take - top-5 net sellers' release) / volume, over `window` sessions. In [-1, 1]."""
    cn, cv = np.cumsum(net, axis=0, dtype=np.float64), np.cumsum(vol, axis=0)
    out = np.full(vol.shape, np.nan)
    for i in range(window - 1, len(dates)):
        n = cn[i] - (cn[i - window] if i >= window else 0)
        v = cv[i] - (cv[i - window] if i >= window else 0)
        s = np.sort(n, axis=1)
        take, give = np.clip(s[:, -5:], 0, None).sum(axis=1), -np.clip(s[:, :5], None, 0).sum(axis=1)
        out[i] = np.where(v > 0, (take - give) / np.where(v > 0, v, 1), np.nan)
    return pd.DataFrame(out, index=dates, columns=symbols).reindex(calendar)
