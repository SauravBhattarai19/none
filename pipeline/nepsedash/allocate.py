"""How to weight a basket: skfolio's risk-based methods vs equal weights, walk-forward.
Universe each month: the 20 most-traded liquid shares with two years of history. Costs are
charged on the weight that changes hands."""
import warnings

import numpy as np
import pandas as pd

from .engine import stats


def compare(m, start, n=20, look=460, step=21, cost=0.006):
    from skfolio import RiskMeasure
    from skfolio.optimization import EqualWeighted, HierarchicalRiskParity, InverseVolatility, MeanRisk
    models = {"equal": lambda: EqualWeighted(), "inverse_vol": lambda: InverseVolatility(),
              "hrp": lambda: HierarchicalRiskParity(risk_measure=RiskMeasure.VARIANCE),
              "min_cvar": lambda: MeanRisk(risk_measure=RiskMeasure.CVAR, max_weights=0.15)}
    tr = m.px["tr"].ffill()
    R = tr.pct_change(fill_method=None).fillna(0).clip(-0.3, 0.3)
    t = m.px["t"].fillna(0).rolling(60).mean()
    out = {k: np.zeros(len(m.cal)) for k in models}
    w0 = {k: pd.Series(dtype=float) for k in models}
    for a in range(max(start, look), len(m.cal) - 1, step):
        ok = m.elig.iloc[a] & m.px["c"].iloc[a - look:a].notna().mean().ge(0.9)
        names = t.iloc[a][ok].nlargest(n).index
        if len(names) < 10:
            continue
        past, fut = R[names].iloc[a - look + 1:a + 1], R[names].iloc[a + 1:a + 1 + step]
        for k, f in models.items():
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                w = pd.Series(f().fit(past).weights_, index=names)
            turn = w.sub(w0[k], fill_value=0).abs().sum()
            v = (1 + fut).cumprod() @ w
            r = v / np.r_[1.0, v.to_numpy()[:-1]] - 1
            r.iloc[0] -= cost * turn
            out[k][a + 1:a + 1 + len(fut)] = r
            end = w * (1 + fut).prod()
            w0[k] = end / end.sum()
    k0 = max(start, look)
    res = {k: stats(v[k0:]) for k, v in out.items()}
    best = min(("inverse_vol", "hrp", "min_cvar"), key=lambda k: abs(res[k].get("maxdd", -1)))
    return {"results": res, "from": str(m.cal[k0].date()), "calmest": best,
            "better_risk": [k for k in res if k != "equal" and res[k].get("sharpe", -9) > res["equal"].get("sharpe", 9)]}
