"""Fill gaps in the raw store. Safe to stop and restart: finished days are skipped.

    python -m nepsedash.backfill days [--from 2011-01-01]
    python -m nepsedash.backfill floorsheet
    python -m nepsedash.backfill indices
"""
import argparse
import sys
import time

import pandas as pd

from . import paths
from .sources.sharesansar import ShareSansar, SourceError

INDICES = {12: "NEPSE", 16: "Sensitive", 10: "Float"}   # names of the rest are read from the site


def trading_days(start):
    """Days the NEPSE index has a value: the exchange's own calendar."""
    d = set(pd.read_csv(paths.REPO / "data" / "nepse-index.csv", usecols=["published_date"])["published_date"].astype(str))
    f = paths.INDEX / "12.parquet"
    if f.exists():
        d |= set(pd.read_parquet(f, columns=["date"])["date"].astype(str).str[:10])
    return sorted(x for x in d if x >= start)


def write_parquet(df, path):
    tmp = path.with_suffix(".tmp")
    df.to_parquet(tmp, index=False, compression="zstd")
    tmp.replace(path)


def days(start, end="9999"):
    paths.ensure()
    todo = [d for d in trading_days(start) if d <= end and not (paths.DAY / f"{d}.parquet").exists()][::-1]
    print(f"{len(todo)} days to fetch", flush=True)
    ss, failed = ShareSansar(delay=1.8), []
    for i, d in enumerate(todo):
        if (paths.DAY / f"{d}.parquet").exists():
            continue
        try:
            write_parquet(ss.day(d), paths.DAY / f"{d}.parquet")
        except SourceError as e:
            failed.append(d)
            print("FAIL", d, e, flush=True)
            if len(failed) > 25 and len(failed) > i / 4:
                sys.exit("too many failures, stopping")
        if i % 200 == 0:
            print(time.strftime("%T"), i, d, flush=True)
    print("done, failed:", failed, flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["days", "floorsheet", "indices"])
    ap.add_argument("--from", dest="start", default="2011-01-01")
    ap.add_argument("--to", dest="end", default="9999")
    a = ap.parse_args()
    if a.what == "days":
        days(a.start, a.end)
    else:
        from . import backfill_more
        getattr(backfill_more, a.what)()
