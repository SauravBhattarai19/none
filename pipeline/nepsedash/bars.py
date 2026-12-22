"""Daily -> weekly / monthly bars, and which bars are finished.

A week runs Sunday to Saturday, so the same grouping works before April 2026
(Sunday-Thursday sessions) and after (Monday-Friday). Bars are labelled with their
last trading day. The newest weekly or monthly bar is "forming" until its period has
no trading weekday left; signals only use finished bars.
"""
import numpy as np
import pandas as pd

from .rules import trading_weekdays

TIMEFRAMES = ("D", "W", "M")
LABEL = {"D": "1D", "W": "1W", "M": "1M"}
PER_YEAR = {"D": 230, "W": 52, "M": 12}


def period_key(dates, tf):
    d = pd.DatetimeIndex(dates)
    if tf == "D":
        return d
    if tf == "W":
        return d - pd.to_timedelta((d.weekday + 1) % 7, unit="D")
    return d.to_period("M").to_timestamp()


def is_closed(last_day, tf):
    """Is the period that contains last_day finished once that session has ended?"""
    if tf == "D":
        return True
    d = pd.Timestamp(last_day)
    days = trading_weekdays(d.date())
    nxt = d + pd.Timedelta(days=1)
    while period_key([nxt], tf)[0] == period_key([d], tf)[0]:
        if nxt.weekday() in days:
            return False
        nxt += pd.Timedelta(days=1)
    return True


def resample(df, tf):
    """df: one security, DatetimeIndex, columns o h l c v t (t = turnover)."""
    if tf == "D":
        return df
    key = period_key(df.index, tf)
    g = df.groupby(key)
    out = g.agg(o=("o", "first"), h=("h", "max"), l=("l", "min"), c=("c", "last"), v=("v", "sum"), t=("t", "sum"))
    out.index = pd.DatetimeIndex(pd.Series(df.index, index=df.index).groupby(key).last().to_numpy())
    return out


def calendar_ends(calendar, tf):
    """For every session: position of the last session of its period, and whether it is that session."""
    key = period_key(calendar, tf)
    last = np.r_[key[1:] != key[:-1], [is_closed(calendar[-1], tf)]]
    return np.asarray(last, bool)
