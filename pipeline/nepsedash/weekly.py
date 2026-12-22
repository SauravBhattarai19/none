"""Heavy job: backtests, badges, model tests, tuning. Results go to results/weekly.json and are
reused by every daily run until the next one, so badges don't flicker from day to day."""
import json
import os
import sys
import time

import numpy as np
import pandas as pd

from . import allocate, evaluate, marketmodels, panel, paths, publish, ranker, search


def forward_check(rets, m, cfg, out):
    """Each January, award badges using only the past; then see how each group did that year."""
    start, _ = evaluate.window(m, cfg)
    cal, basket, nepse = m.cal[start:], rets["basket"], rets["nepse"]
    names = [k for k in out if out[k]["trades"]["n"] >= cfg["min_trades"]]
    rows = []
    for y in range(cal[0].year + 5, cal[-1].year + 1):
        past, now = cal < pd.Timestamp(y, 1, 1), cal.year == y
        mid = cal[0] + (pd.Timestamp(y, 1, 1) - cal[0]) / 2
        ok = [k for k in names if (rets[k][past] != 0).mean() > 0.6]
        good = set(evaluate.stepm(rets.loc[past, ok].sub(basket[past], axis=0), cfg["family_error"], 300))
        g = {"proven": [], "weak": [], "failed": []}
        for k in ok:
            b = evaluate.badge(rets[k][past].to_numpy(), basket[past].to_numpy(), nepse[past].to_numpy(), cal[past], cfg, mid, 10 ** 6, k in good)
            if b in g:
                g[b].append(k)
        tot = lambda r: float(np.prod(1 + r[now]) - 1)  # noqa: E731,B023
        rows.append({"year": y, "nepse": tot(nepse), "basket": tot(basket), **{b: {"n": len(v), "ret": float(np.mean([tot(rets[k]) for k in v])) if v else None} for b, v in g.items()}})
    return rows


def curves(rets):
    """Weekly growth of 1, thinned for the site."""
    w = (1 + rets).cumprod()
    w = w.groupby(w.index.to_period("W-SAT")).last()
    return {"t": [int(p.end_time.strftime("%Y%m%d")) for p in w.index], "v": {k: publish.sig(w[k].to_numpy(), 4).tolist() for k in w}}


def main(fast=False):
    t0 = time.time()
    log = lambda *a: print(f"{time.time() - t0:7.0f}s", *a, flush=True)  # noqa: E731
    m = panel.compute(panel.load())
    cfg = evaluate.config()
    log("theories computed", len(m.syms), "shares")
    out, bench, rets, _ = evaluate.evaluate(m, reps=300 if fast else 2000)
    A = panel.market_arrays(m)
    start, _ = evaluate.window(m, cfg)
    log("backtests", {b: sum(v["badge"] == b for v in out.values()) for b in ("proven", "weak", "failed", "short")})
    tested = [k for k in out if out[k]["badge"] != "short"]
    res = {"tested": str(m.cal[-1].date()), "badges": out, "bench": bench, "curves": curves(rets), "overfit": evaluate.overfitting(rets, tested)}
    res["forward"] = forward_check(rets, m, cfg, out)
    log("forward check")
    c = m.index["close"].ffill()
    first = m.cal[start]
    g = marketmodels.regime(c, first)
    log("state models beat holding:", g["beats"])
    v = marketmodels.volatility(c, first)
    log("volatility", v["model"])
    refs = {"nepse": rets["nepse"].reindex(m.cal).fillna(0).to_numpy(), "basket": rets["basket"].reindex(m.cal).fillna(0).to_numpy(), "momentum": rets["momentum|D"].reindex(m.cal).fillna(0).to_numpy()}
    score, info = ranker.walk_forward(m)
    judged, _, _ = ranker.judge(m, A, score, refs, evaluate.run, evaluate.trade_stats)
    log("ranking model passes:", judged["passes"])
    alloc = allocate.compare(m, start)
    log("weights", alloc["better_risk"])
    res["models"] = {"regime": g, "volatility": {"model": v["model"], "qlike": v["qlike"], "today": v["next"]},
                     "ranges": marketmodels.ranges(v), "ranker": {**judged, **info, "top": score.iloc[-1].dropna().nlargest(30).index.tolist() if judged["passes"] else []}, "weights": alloc}
    old = paths.RESULTS / "weekly.json"
    if fast:
        res["search"] = json.loads(old.read_text()).get("search") if old.exists() else None
    else:
        res["search"] = search.tune(m, cfg)
        log("tuning helped", res["search"]["tuned_better"], "of", res["search"]["of"])
    paths.RESULTS.mkdir(parents=True, exist_ok=True)
    tmp = old.with_suffix(".tmp")
    tmp.write_text(json.dumps(publish.clean(res, 5)))
    tmp.replace(old)
    log("saved")
    return m, res


def job(fast):
    """What cron runs on Saturdays: test everything again, then rebuild the site with the new badges."""
    import argparse
    import fcntl
    import traceback

    from . import daily
    with open(paths.STORE / "run.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            daily.log("another run is still working")
            return
        try:
            main(fast)
        except Exception as e:  # noqa: BLE001 - reported on the site and as an issue
            traceback.print_exc()
            daily.announce({"ok": False, "as_of": daily.state().get("published") or "never", "at": pd.Timestamp.now(daily.NPT).isoformat(timespec="minutes"),
                            "message": f"The weekly strategy tests failed ({type(e).__name__}: {e})"[:400] + ". Prices still update; the badges are from the last good test."})
            sys.exit(1)
        daily.run(argparse.Namespace(now=True, no_push=False, rehearse_failure=False))


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "8")
    main(fast="--fast" in sys.argv) if "--only" in sys.argv else job(fast="--fast" in sys.argv)
