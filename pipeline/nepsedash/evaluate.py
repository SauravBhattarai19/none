"""Backtest every theory on every timeframe and award the badges (config/badges.toml).

The rules are textbook rules, so no year was used to tune them. What can still fool us
is trying many: the StepM test (Romano & Wolf 2005, `arch` library) bounds the chance of
even one false "Proven", and purgedcv's deflated Sharpe and overfitting probability are
reported next to it.
"""
import json
import tomllib

import numpy as np
import pandas as pd

from . import paths
from .bars import TIMEFRAMES
from .engine import SLOTS, simulate, stats
from .panel import daily_state, market_arrays
from .theories import THEORIES


def config():
    with open(paths.CONFIG / "badges.toml", "rb") as f:
        return tomllib.load(f)


def window(m, cfg):
    """(position of the first tested session, date that splits the two halves)."""
    med = m.elig.sum(axis=1).groupby(m.cal.year).median()
    year = next(y for y in med.index if (med.loc[y:] >= cfg["min_shares"]).all())
    start = m.cal.searchsorted(pd.Timestamp(year, 1, 1))
    return start, m.cal[start] + (m.cal[-1] - m.cal[start]) / 2


def run(m, A, state, elig=None):
    e = (m.elig if elig is None else elig).to_numpy(bool)
    return simulate(state, e, A["px"], A["close"], A["lock_up"], A["lock_dn"], A["last"], A["cost"], A["tax_s"],
                    A["tax_l"], A["days"], A["settle"], SLOTS)


def trade_stats(tr, cal):
    done = tr[tr[:, 5] == 0]
    if not len(done):
        return {"n": 0}
    net, d = done[:, 4], (cal[done[:, 2].astype(int)] - cal[done[:, 1].astype(int)]).days
    q = np.quantile(net, [0.1, 0.25, 0.5, 0.75, 0.9])
    win, loss = net[net > 0], net[net <= 0]
    return {"n": int(len(net)), "win": float((net > 0).mean()), "avg": float(net.mean()), "q": [round(float(x), 4) for x in q],
            "days": float(np.median(d)), "gain": float(win.mean()) if len(win) else 0.0, "loss": float(loss.mean()) if len(loss) else 0.0}


def everything(m, tfs=TIMEFRAMES):
    """name|tf -> (daily returns, invested share, trades), plus the two benchmarks."""
    A = market_arrays(m)
    out = {}
    for tf in tfs:
        for k, s in m.states[tf].items():
            out[f"{k}|{tf}"] = run(m, A, daily_state(m, tf, s))
    out["basket"] = run(m, A, m.elig.to_numpy(bool) | (m.px["c"].ffill().notna().to_numpy()))
    nepse = m.index["close"].ffill().pct_change().fillna(0).to_numpy()
    return A, out, nepse


def badge(R, bench, nepse, dates, cfg, split, n_trades, stepm):
    """R: daily returns of one theory over its live years."""
    yrs = (dates[-1] - dates[0]).days / 365.25 if len(dates) else 0
    if n_trades < cfg["min_trades"] or yrs < cfg["min_years"]:
        return "short"
    c = lambda r, w=slice(None): stats(r[w]).get("cagr", -9)  # noqa: E731
    if not (c(R) > c(bench) and c(R) > c(nepse)):
        return "failed"
    first = dates < split
    if min(first.sum(), (~first).sum()) < 230:
        return "weak"
    halves = all(c(R, w) > c(b, w) for w in (first, ~first) for b in (bench, nepse))
    return "proven" if halves and stepm else "weak"


def stepm(ex, size, reps=1000, seed=7):
    """Names whose average excess return is positive at family-wise error `size`."""
    from arch.bootstrap import StepM
    losses = -ex                                      # StepM looks for smaller losses than the benchmark's
    s = StepM(np.zeros(len(ex)), losses, size=size, block_size=20, reps=reps, bootstrap="stationary", studentize=True, seed=seed)
    s.compute()
    return list(s.superior_models)


def evaluate(m, tfs=TIMEFRAMES, reps=1000):
    cfg = config()
    A, res, nepse = everything(m, tfs)
    cal = m.cal
    start, split = window(m, cfg)
    basket = res["basket"][0]
    names = [k for k in res if k != "basket"]
    live = {}
    for k in names:
        inv = res[k][1]
        first = int(np.argmax(inv > 0)) if (inv > 0).any() else len(cal)
        live[k] = max(start, first)
    full = [k for k in names if live[k] <= start + 460]      # tested together: (nearly) the whole period
    ex = pd.DataFrame({k: res[k][0][start:] - basket[start:] for k in full})
    superior = set(stepm(ex, cfg["family_error"], reps)) if len(full) else set()
    out = {}
    for k in names:
        w = slice(live[k], None)
        r, b, n, d = res[k][0][w], basket[w], nepse[w], cal[w]
        t = trade_stats(res[k][2][res[k][2][:, 1] >= live[k]] if len(res[k][2]) else res[k][2], cal)
        s = stats(r)
        first = d < split
        half = lambda x: [stats(x[z]).get("cagr") if z.sum() >= 230 else None for z in (first, ~first)]  # noqa: E731,B023
        out[k] = {"badge": badge(r, b, n, d, cfg, split, t["n"], k in superior), "from": str(d[0].date()) if len(d) else None, **s, "trades": t,
                  "invested": float(res[k][1][w].mean()) if len(d) else 0.0, "basket": stats(b).get("cagr"), "nepse": stats(n).get("cagr"),
                  "halves": half(r), "halves_basket": half(b), "halves_nepse": half(n), "stepm": k in superior,
                  "years": {int(y): float(np.prod(1 + r[d.year == y]) - 1) for y in sorted(set(d.year))}}
    bench = {"basket": stats(basket[start:]), "nepse": stats(nepse[start:])}
    rets = pd.DataFrame({k: res[k][0] for k in names} | {"basket": basket, "nepse": nepse}, index=cal).iloc[start:]
    bench |= {"from": str(cal[start].date()), "split": str(split.date())}
    return out, bench, rets, res


def overfitting(rets, names):
    """Deflated Sharpe of the best theory and probability of backtest overfitting across all of them."""
    from purgedcv import deflated_sharpe_ratio, probability_of_backtest_overfitting
    R = rets[names].sub(rets["basket"], axis=0)
    sr = R.mean() / R.std()
    out = {"tried": len(names), "best": sr.idxmax()}
    for f, call in (("dsr", lambda: deflated_sharpe_ratio(R[sr.idxmax()].to_numpy(), len(names), float(sr.var()))),
                    ("pbo", lambda: probability_of_backtest_overfitting(R.to_numpy().T, n_splits=12))):
        try:
            v = call()
            out[f] = float(getattr(v, "pbo", v))
        except Exception as e:  # noqa: BLE001 - reported as missing, never guessed
            out[f] = None
            out[f + "_error"] = f"{type(e).__name__}: {e}"[:200]
    return out


def table(out):
    rows = [(k, v["badge"], v.get("cagr"), v.get("sharpe"), v.get("maxdd"), v["invested"], v["trades"]["n"], v["trades"].get("win"), v["trades"].get("avg"),
             v["halves"], v["stepm"]) for k, v in out.items()]
    d = pd.DataFrame(rows, columns=["theory", "badge", "cagr", "sharpe", "maxdd", "inv", "n", "win", "avg", "halves", "stepm"])
    return d.sort_values("cagr", ascending=False)


if __name__ == "__main__":
    from . import panel
    m = panel.compute(panel.load())
    out, bench, rets, _ = evaluate(m)
    print(json.dumps(bench))
    print(table(out).round(3).to_string())
    print(overfitting(rets, [k for k in out if out[k]["badge"] != "short"]))
