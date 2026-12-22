"""NEPSE backtest engine: many shares, one long-only rule, realistic trading.

  * decided at a close, traded at the NEXT session's average price (VWAP) plus slippage
  * no trade when the share didn't trade that day, no buying when it is locked at the
    upper limit, no selling when it is locked at the lower limit; the order waits
  * bought shares can't be sold before they settle (T+2)
  * commission, SEBON fee, DP charge and gains tax at the rates of that date
  * a share that stops trading for good is closed at its last price
Every share the rule picks is held: each position starts with one unit of money and drifts;
with fewer than SLOTS positions the rest sits in cash at 0%. vectorbt is used in the tests to check the
arithmetic (without the NEPSE-only rules it doesn't know).
"""
import numpy as np
from numba import njit

SLOTS = 10


@njit(cache=True)
def simulate(state, elig, px, close, lock_up, lock_dn, last, cost, tax_s, tax_l, days, settle, slots):
    """All 2-D arrays are sessions x shares; state/elig are known at that session's close.

    px: traded average price (nan = no trade), close: carried-forward close, last: index of
    each share's final session (or T if still trading), days: calendar day numbers.
    Returns (daily return, invested fraction, trades[n,6]: share, in, out, gross, net, open?).
    """
    T, N = px.shape
    pnl, base, held = np.zeros(T), np.zeros(T), np.zeros(T)
    trades = np.empty((T * 4 + N * 8, 6))
    n = 0
    for j in range(N):
        pos, units, val, t_in, p_in = False, 0.0, 0.0, 0, 0.0
        for t in range(1, T):
            if pos:
                base[t] += val
                held[t] += 1
                p = px[t, j]
                gone = t >= last[j]
                sell = (not state[t - 1, j]) and np.isfinite(p) and (not lock_dn[t, j]) and (t - t_in > settle)
                if sell or gone:
                    out = p if sell else close[t, j]
                    got = units * out * (1 - cost[t])
                    gain = got - 1.0
                    if gain > 0:
                        got -= gain * (tax_l[t] if days[t] - days[t_in] > 365 else tax_s[t])
                    pnl[t] += got - val
                    if n == trades.shape[0]:
                        bigger = np.empty((n * 2, 6))
                        bigger[:n] = trades
                        trades = bigger
                    trades[n, 0], trades[n, 1], trades[n, 2] = j, t_in, t
                    trades[n, 3], trades[n, 4], trades[n, 5] = out / p_in - 1, got - 1.0, 0.0
                    n += 1
                    pos = False
                else:
                    new = units * close[t, j]
                    pnl[t] += new - val
                    val = new
            elif state[t - 1, j] and elig[t - 1, j] and np.isfinite(px[t, j]) and (not lock_up[t, j]) and t < last[j] - 1:
                pos, t_in, p_in = True, t, px[t, j]
                units = (1 - cost[t]) / p_in
                val = units * close[t, j]
                base[t] += 1.0
                held[t] += 1
                pnl[t] += val - 1.0
        if pos:
            if n == trades.shape[0]:
                bigger = np.empty((n * 2, 6))
                bigger[:n] = trades
                trades = bigger
            trades[n, 0], trades[n, 1], trades[n, 2] = j, t_in, T - 1
            trades[n, 3], trades[n, 4], trades[n, 5] = close[T - 1, j] / p_in - 1, val - 1.0, 1.0
            n += 1
    ret, inv = np.zeros(T), np.zeros(T)
    for t in range(T):
        cash = max(0.0, slots - held[t])
        tot = base[t] + cash
        if tot > 0:
            ret[t] = pnl[t] / tot
            inv[t] = base[t] / tot
    return ret, inv, trades[:n].copy()


@njit(cache=True)
def latch(enter, leave, max_bars):
    """In from an enter bar until a leave bar (or max_bars). A bar with both stays out."""
    on, k = False, 0
    s = np.zeros(len(enter), np.bool_)
    for i in range(len(enter)):
        if on:
            k += 1
            if leave[i] or (max_bars > 0 and k >= max_bars):
                on = False
        elif enter[i] and not leave[i]:
            on, k = True, 0
        s[i] = on
    return s


def stats(ret, per_year=230):
    r = np.asarray(ret, float)
    if len(r) < 60:
        return {}
    eq = np.cumprod(1 + r)
    yrs = len(r) / per_year
    sd = r.std(ddof=1)
    return {"cagr": float(eq[-1] ** (1 / yrs) - 1), "vol": float(sd * per_year ** 0.5),
            "sharpe": float(r.mean() / sd * per_year ** 0.5) if sd > 0 else 0.0,
            "maxdd": float((eq / np.maximum.accumulate(np.r_[1.0, eq])[1:] - 1).min()), "total": float(eq[-1] - 1)}
