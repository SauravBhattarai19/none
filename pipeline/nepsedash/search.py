"""Does tuning help? Every theory is re-run with faster and slower settings. Each January the
setting with the best past Sharpe ratio is used for the next year only, so the "tuned" record is
out of sample. It is compared with the untouched textbook setting. Weekly job."""
import numpy as np
import pandas as pd

from . import panel, theories
from .engine import stats
from .evaluate import run, window
from .panel import daily_state, market_arrays

SCALES = (0.5, 0.7, 1.0, 1.4, 2.0)
FIXED = {"cloud", "rsi2_exit", "swing", "hs", "flag"}


def scaled(k):
    return {tf: {n: v if n in FIXED else max(2, round(v * k)) for n, v in p.items()} for tf, p in theories.PARAMS.items()}


def tune(m0, cfg):
    A = market_arrays(m0)
    base = theories.PARAMS.copy()
    R = {}
    try:
        for k in SCALES:
            theories.PARAMS.update(scaled(k))            # inherited by the forked workers
            m = m0 if k == 1.0 and m0.states else panel.compute(panel.load(until=m0.cal[-1]))
            for tf in m.states:
                for name in theories.PER_SHARE:
                    R[name, tf, k] = run(m, A, daily_state(m, tf, m.states[tf][name]))[0]
    finally:
        theories.PARAMS.update(base)
    start, _ = window(m0, cfg)
    years = sorted(set(m0.cal[start:].year))
    out = {}
    for name in theories.PER_SHARE:
        for tf in base:
            tuned, picks = np.zeros(len(m0.cal)), {}
            for y in years[2:]:                            # two years of record before the first choice
                past, now = slice(start, m0.cal.searchsorted(pd.Timestamp(y, 1, 1))), m0.cal.year == y
                best = max(SCALES, key=lambda k: stats(R[name, tf, k][past]).get("sharpe", -9))  # noqa: B023
                tuned[now], picks[y] = R[name, tf, best][now], best
            live = m0.cal.searchsorted(pd.Timestamp(years[2], 1, 1))
            out[f"{name}|{tf}"] = {"tuned": stats(tuned[live:]), "textbook": stats(R[name, tf, 1.0][live:]), "picks": picks,
                                   "grid": {str(k): stats(R[name, tf, k][start:]).get("cagr") for k in SCALES}}
    better = [k for k, v in out.items() if v["tuned"].get("sharpe", 0) > v["textbook"].get("sharpe", 0)]
    return {"results": out, "tuned_better": len(better), "of": len(out)}
