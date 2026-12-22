"""Models of the whole market, each against a simple baseline, always out of sample.

Regime     statistical jump model (Shu, Yu & Mulvey 2024) refitted every quarter on past data only
           and the plain rule "above the 200-day average", both against simply holding NEPSE.
           The dashboard's bull / sideways / bear word always uses the plain rule: whether the jump
           model beat it depended on the year the test began (2014: no, 2016: yes), so it isn't robust.
Volatility GARCH family (`arch`) vs a 20-day moving average of squared returns, judged by QLIKE.
Ranges     the middle 80% of past outcomes scaled by the volatility forecast, with the share of
           days that really fell inside (coverage).
"""
import warnings

import numpy as np
import pandas as pd

from .engine import stats

FEE = 0.006          # one switch in or out of the market


def _features(r):
    """The jump-model papers' inputs: downside deviation and Sortino ratio at three half-lives."""
    neg = np.minimum(r, 0) ** 2
    out = {}
    for h in (5, 20, 60):
        dd = np.sqrt(neg.ewm(halflife=h).mean())
        out[f"dd{h}"] = np.log(dd + 1e-4)
        out[f"sortino{h}"] = r.ewm(halflife=h).mean() / (dd + 1e-4)
    return pd.DataFrame(out)


def timing(r, on):
    """Daily returns of holding the index only when `on` (decided the day before), with switching costs."""
    pos = pd.Series(on, index=r.index).shift(1, fill_value=False).astype(float)
    return r * pos - FEE * pos.diff().abs().fillna(0)


def jump_states(r, first, penalties=(10.0, 30.0, 60.0, 100.0), refit=63, lookback=1500):
    """Walk-forward bull state. Each quarter: fit on the past, pick the penalty that did best in the last two years."""
    from jumpmodels.jump import JumpModel
    X = _features(r)
    on, prob = np.zeros(len(r), bool), np.full(len(r), np.nan)
    k = r.index.searchsorted(first)
    while k < len(r):
        a = max(60, k - lookback)
        past, fut = X.iloc[a:k], X.iloc[a:min(k + refit, len(r))]
        mu, sd = past.mean(), past.std()
        best = None
        for lam in penalties:
            m = JumpModel(n_components=2, jump_penalty=lam, cont=False, random_state=0)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                m.fit((past - mu) / sd, r.iloc[a:k], sort_by="cumret")
                lab = np.asarray(m.predict_online((fut - mu) / sd))
            val = slice(max(0, k - a - 460), k - a)
            score = stats(timing(r.iloc[a:k].iloc[val], lab[:k - a][val] == 0)).get("sharpe", -9)
            if best is None or score > best[0]:
                best = (score, lab)
        on[k:k + refit] = best[1][k - a:] == 0
        k += refit
    return on


def label(close):
    """bull: above the 200-day average and the 50-day average rising. bear: the opposite of both. Otherwise sideways."""
    c = close.dropna()
    slope = c.rolling(50).mean().pipe(lambda x: x / x.shift(20) - 1)
    on = c > c.rolling(200).mean()
    return pd.Series(np.where(on & (slope > 0), "bull", np.where(~on & (slope < 0), "bear", "sideways")), index=c.index)


def after(close, lab, first, days=20):
    """What followed each state in the past: share of rises and the median move over the next `days` sessions."""
    c = close.dropna()
    f = (c.shift(-days) / c - 1)[c.index >= first].dropna()
    g = lab.reindex(f.index)
    return {k: {"n": int((g == k).sum()), "up": float((f[g == k] > 0).mean()), "median": float(f[g == k].median())} for k in ("bull", "sideways", "bear")}


def regime(close, first="2014-01-01"):
    """Would switching in and out of NEPSE on either state model have beaten holding it?"""
    c = close.dropna()
    r = c.pct_change().fillna(0)
    k = c.index.searchsorted(pd.Timestamp(first))
    mid = k + (len(c) - k) // 2
    R = {"hold": r, "average": timing(r, (c > c.rolling(200).mean()).to_numpy()), "jump": timing(r, jump_states(r, pd.Timestamp(first)))}
    res = {n: {"all": stats(x.iloc[k:]), "first": stats(x.iloc[k:mid]), "second": stats(x.iloc[mid:])} for n, x in R.items()}
    beats = {n: all(res[n][w]["cagr"] > res["hold"][w]["cagr"] for w in ("all", "first", "second")) for n in ("average", "jump")}
    return {"tests": res, "beats": beats, "from": str(c.index[k].date())}


def volatility(close, first="2014-01-01", refit=21):
    """One-day variance forecasts: GARCH(1,1), GJR, EGARCH vs a 20-day average. Winner by QLIKE on past years."""
    from arch import arch_model
    r = 100 * np.log(close.dropna()).diff().dropna()
    k = r.index.searchsorted(pd.Timestamp(first))
    ahead = {"average": float(r.pow(2).tail(20).mean())}          # variance expected for the NEXT session
    F = {"average": r.pow(2).rolling(20).mean().shift(1)}
    specs = {"garch": dict(vol="GARCH", p=1, q=1), "gjr": dict(vol="GARCH", p=1, o=1, q=1), "egarch": dict(vol="EGARCH", p=1, o=1, q=1)}
    for name, sp in specs.items():
        f = np.full(len(r), np.nan)
        for s in range(k, len(r), refit):
            am = arch_model(r.iloc[:min(s + refit, len(r))], mean="Constant", dist="t", **sp)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                fit = am.fit(last_obs=s, disp="off", show_warning=False)
                v = fit.forecast(horizon=1, start=s - 1, reindex=False).variance.to_numpy()[:, 0]
            m = min(refit, len(r) - s)
            f[s:s + m] = v[:m]
            ahead[name] = float(v[-1])
        F[name] = pd.Series(f, index=r.index)
    act = r.pow(2).clip(lower=1e-4)
    q = {n: float((act / x + np.log(x)).iloc[k:].replace([np.inf, -np.inf], np.nan).mean()) for n, x in F.items()}
    win = min(q, key=q.get)
    return {"model": win, "qlike": q, "forecast": np.sqrt(F[win]) / 100, "next": float(np.sqrt(ahead[win]) / 100), "returns": r / 100, "start": r.index[k]}


def ranges(vol, horizons=(1, 5, 21), level=0.8):
    """Range of the index over the next days: past standardised moves x today's volatility, and how often it held."""
    r, s = vol["returns"], vol["forecast"]
    k = r.index.searchsorted(vol["start"])
    out = {}
    for h in horizons:
        move = r.rolling(h).sum().shift(-h + 1)                # return over the h days that start today
        z = move / (s * np.sqrt(h))
        lo = z.shift(h).expanding(250).quantile((1 - level) / 2)
        hi = z.shift(h).expanding(250).quantile((1 + level) / 2)
        ok = z.notna() & lo.notna()
        ok.iloc[:k] = False
        inside = ((z >= lo) & (z <= hi))[ok]
        now = vol["next"] * np.sqrt(h)
        zz = z.dropna()
        out[h] = {"low": float(np.exp(zz.quantile((1 - level) / 2) * now) - 1), "high": float(np.exp(zz.quantile((1 + level) / 2) * now) - 1),
                  "level": level, "coverage": float(inside.mean()), "n": int(len(inside))}
    return out
