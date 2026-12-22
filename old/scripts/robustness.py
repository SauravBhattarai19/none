"""How much of the plan's track record is luck of one model fit?

    python scripts/robustness.py --seeds 20 --workers 8     # HPC: hours on a laptop, minutes on many cores
    python scripts/robustness.py --seeds 2 --workers 2      # quick check

Re-runs the whole walk-forward procedure (quarterly model refits from 2016,
scores, the model portfolio from 2017 with the plan's rules) many times:

  seeds      the same model with a different random seed. The seed decides
             which 10% of each quarter's training rows are held back to stop
             the boosting early, so this is the spread you get from refitting
             an equally good model: the honest error bar on the record.
  variants   one change at a time: factor rank only (no model), model rank
             only, smaller trees, slower learning, no early stopping, and the
             plan's rules without the market stance.

Writes data/research/robustness.json; the Track record page shows the spread
next to the plan's own numbers. Prints a table too. Nothing here changes the
plan's rules (CLAUDE.md: don't re-tune to the best row).
"""
import argparse
import datetime as dt
import json
import multiprocessing as mp
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import invest as I  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "data" / "research" / "robustness.json"
SPLIT = "2021-01-01"

VARIANTS = [   # name, label, model keyword changes, which rank the score uses, use the stance
    ("factor", "Factor rank only (no model)", {}, "factor", True),
    ("model", "Model rank only", {}, "model", True),
    ("small", "Smaller trees (7 leaves)", {"max_leaf_nodes": 7}, "blend", True),
    ("slow", "Slower learning (0.015, 600 rounds)", {"learning_rate": 0.015, "max_iter": 600}, "blend", True),
    ("noes", "No early stopping", {"early_stopping": False}, "blend", True),
    ("nostance", "No market stance (always invested)", {}, "blend", False),
]

G = {}   # shared with forked workers: L, M, X


def model_factory(seed=0, **kw):
    from sklearn.ensemble import HistGradientBoostingRegressor
    args = dict(max_iter=300, learning_rate=0.03, max_leaf_nodes=15, min_samples_leaf=300,
                l2_regularization=1.0, random_state=seed)
    args.update(kw)
    return lambda: HistGradientBoostingRegressor(**args)


def run(job):
    name, seed, kw, rank, use_stance, threads = job
    from threadpoolctl import threadpool_limits
    t0 = time.time()
    with threadpool_limits(threads):
        I.new_model = model_factory(seed, **kw)
        X, _, _ = I.score(G["X"], G["L"]["D"])
        if rank != "blend":
            X["blend"] = X[f"{rank}_rank"]
            X["score"] = I.smoothed_score(X)
        R = I.simulate(G["L"], G["M"], X, use_stance=use_stance)
    eq = R["equity"]
    p = I.perf(eq)
    part = lambda lo, hi: I.perf(eq[(eq.index >= lo) & (eq.index < hi)])["cagr"]  # noqa: E731
    return {"name": name, "seed": seed, "cagr": round(100 * p["cagr"], 2), "maxdd": round(100 * p["maxdd"], 2),
            "early": round(100 * part(I.BACKTEST_FROM, SPLIT), 2), "late": round(100 * part(SPLIT, "2100"), 2),
            "trades": len(R["trades"]), "secs": round(time.time() - t0)}


def spread(v):
    v = np.asarray(v, dtype=float)
    return {"median": round(float(np.median(v)), 2), "p10": round(float(np.percentile(v, 10)), 2),
            "p90": round(float(np.percentile(v, 90)), 2), "min": round(float(v.min()), 2), "max": round(float(v.max()), 2)}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--seeds", type=int, default=20)
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 2)
    ap.add_argument("--no-variants", action="store_true")
    ap.add_argument("--out", type=Path, default=OUT_PATH)
    args = ap.parse_args()
    t0 = time.time()
    L = I.load()
    M = I.market(L)
    G.update(L=L, M=M, X=I.model_rows(L, M))
    threads = max(1, (os.cpu_count() or 2) // args.workers)
    jobs = [("seed", s, {}, "blend", True, threads) for s in range(args.seeds)]
    if not args.no_variants:
        jobs += [(n, 0, kw, rank, st, threads) for n, _, kw, rank, st in VARIANTS]
    print(f"{len(jobs)} runs on {args.workers} workers x {threads} threads; data to {L['D'][-1]}")
    with ProcessPoolExecutor(max_workers=args.workers, mp_context=mp.get_context("fork")) as ex:   # workers share L, M, X
        res = list(ex.map(run, jobs))
    seeds = [r for r in res if r["name"] == "seed"]
    labels = {n: lab for n, lab, *_ in VARIANTS}
    variants = [dict(r, label=labels[r["name"]]) for r in res if r["name"] != "seed"]
    out = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data_to": L["D"][-1], "from": I.BACKTEST_FROM, "split": SPLIT,
        "seeds": seeds, "variants": variants,
        "spread": {k: spread([r[k] for r in seeds]) for k in ("cagr", "maxdd", "early", "late")} if seeds else None,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(out, indent=1))
    print(f"{'run':10s} {'seed':>4s} {'CAGR':>6s} {'worst':>7s} {'2017-20':>8s} {'2021-':>6s} {'trades':>6s}")
    for r in seeds + variants:
        print(f"{r['name']:10s} {r['seed']:4d} {r['cagr']:6.1f} {r['maxdd']:7.1f} {r['early']:8.1f} {r['late']:6.1f} {r['trades']:6d}")
    if seeds:
        s = out["spread"]["cagr"]
        print(f"seeds: CAGR median {s['median']}% (10-90%: {s['p10']} to {s['p90']}); worst fall median {out['spread']['maxdd']['median']}%")
    print(f"wrote {args.out} in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
