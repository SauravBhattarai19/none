"""Dated trading rules and costs (config/market_rules.toml)."""
import datetime as dt
import tomllib
from functools import lru_cache

import numpy as np
import pandas as pd

from .paths import CONFIG


@lru_cache
def rules():
    with open(CONFIG / "market_rules.toml", "rb") as f:
        return tomllib.load(f)


def _asof(table, date):
    d = date if isinstance(date, dt.date) else dt.date.fromisoformat(str(date)[:10])
    rows = [r for r in rules()[table] if r["from"] <= d]
    return rows[-1]


def commission_percent(date, value):
    row = _asof("commission", date)
    pct = next(p for cap, p in row["slabs"] if value <= cap)
    return max(pct, 100 * row.get("minimum", 0) / value)


def side_cost(date, value=None, slippage=True):
    """Cost of one buy or sell as a fraction of its value."""
    a, f = rules()["assumptions"], rules()["fees"]
    value = value or a["trade_value"]
    pct = commission_percent(date, value) + f["sebon_percent"] + 100 * f["dp_charge"] / value
    return (pct + (a["slippage_percent"] if slippage else 0)) / 100


def _by_date(index, table, fn):
    """fn(row's first day) spread over a date index."""
    out = np.empty(len(index))
    starts = [pd.Timestamp(r["from"]) for r in rules()[table]]
    k = np.searchsorted(starts, pd.DatetimeIndex(index), side="right") - 1
    vals = [fn(s) for s in starts]
    for j, v in enumerate(vals):
        out[k == j] = v
    return out


def side_cost_series(index, slippage=True):
    return _by_date(index, "commission", lambda s: side_cost(s.date(), slippage=slippage))


def price_limit_series(index):
    return _by_date(index, "price_limit", lambda s: _asof("price_limit", s.date())["percent"])


def gains_tax(date, days_held):
    r = _asof("gains_tax", date)
    return (r["long"] if days_held > 365 else r["short"]) / 100


def trading_weekdays(date):
    return set(_asof("week", date)["days"])
