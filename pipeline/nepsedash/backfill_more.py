"""The shorter backfills: broker trades since 2025, every index since 2011, companies."""
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor

import pandas as pd

from . import paths
from .backfill import trading_days, write_parquet
from .sources import floorsheet as fs
from .sources.sharesansar import ShareSansar, SourceError

FLOOR_FROM = "2025-01-01"


def floorsheet():
    paths.ensure()
    todo = [d for d in trading_days(FLOOR_FROM) if not (paths.FLOOR / f"{d}.parquet").exists()]
    print(len(todo), "days", flush=True)

    def one(d):
        try:
            df = fs.from_archive(d)
        except Exception as e:  # noqa: BLE001 - reported, retried next run
            return d, f"ERR {e}"
        if df is None:
            return d, "missing"
        write_parquet(df, paths.FLOOR / f"{d}.parquet")
        return d, "ok"

    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(one, todo))
    print("not ok:", [r for r in res if r[1] != "ok"], flush=True)


def index_ids(ss):
    html = ss._request("GET", "/index-history-data")
    return {int(a): re.sub(r"&amp;", "&", b).strip() for a, b in re.findall(r'<option value="(\d+)"[^>]*>([^<]+)', html)}


def indices(until=None):
    paths.ensure()
    ss = ShareSansar(delay=1.0)
    ss.s.headers.pop("X-Requested-With")
    ids = index_ids(ss)
    ss.s.headers["X-Requested-With"] = "XMLHttpRequest"
    (paths.INDEX / "ids.json").write_text(json.dumps(ids, indent=1))
    end = until or max(trading_days("2020-01-01"))
    for i, name in ids.items():
        out = paths.INDEX / f"{i}.parquet"
        old = pd.read_parquet(out) if out.exists() else None
        start = old["date"].max() if old is not None else "2011-01-01"
        try:
            new = ss.index_history(i, start, end)
        except SourceError as e:
            print("FAIL", name, e, flush=True)
            continue
        df = new if old is None else pd.concat([old[~old["date"].isin(new.get("date", []))], new])
        if len(df):
            write_parquet(df.sort_values("date"), out)


def ordinary_shares():
    """Traded in the last month first, then the ones that stopped trading (needed for honest history).
    Bonds, funds and promoter shares have no company reports of their own."""
    from .clean import classify
    seen = {}
    for f in sorted(paths.DAY.glob("*.parquet")):
        for s in pd.read_parquet(f, columns=["symbol"])["symbol"]:
            seen[s] = f.stem
    kind = classify(seen)
    keep = [s for s in seen if kind[s][0] in ("equity", "unknown") and re.fullmatch(r"[A-Z0-9&-]+", s)]
    recent = sorted(paths.DAY.glob("*.parquet"))[-20].stem
    return sorted(keep, key=lambda s: (seen[s] < recent, s))


def companies(symbols=None, again=False):
    """Fundamentals of the latest quarter, dividends and rights for every listed share."""
    paths.ensure()
    ss = ShareSansar(delay=1.8)
    if symbols is None:
        symbols = ordinary_shares()
    bad = []
    for n, sym in enumerate(symbols):
        out = paths.ACTIONS / f"{sym}.json"
        if out.exists() and not again:
            continue
        try:
            info = ss.company(sym)
            if not info["companyid"]:
                raise SourceError("no company id")
            q = ss.quarterly(info)
            rec = {"info": info, "dividends": ss.dividends(info["companyid"]), "rights": ss.rights(info["companyid"])}
        except (SourceError, ValueError) as e:
            bad.append(sym)
            print("FAIL", sym, e, flush=True)
            continue
        if q["items"]:
            p = re.sub(r"\W+", "-", q["period"] or "unknown")
            d = paths.FUND / sym
            d.mkdir(exist_ok=True)
            (d / f"{p}.json").write_text(json.dumps(q))
        out.write_text(json.dumps(rec))
        if n % 50 == 0:
            print(n, sym, flush=True)
    if bad:
        print("failed", bad, flush=True)


def sectors():
    """symbol -> ShareSansar sector for every security ever traded: ask for one sector at a time on
    the days that cover the most symbols we can't place yet."""
    import duckdb
    paths.ensure()
    from .clean import classify, site_sectors
    f, known = paths.RAW / "sectors.json", site_sectors()
    d = duckdb.sql(f"""select regexp_extract(filename, '(\\d{{4}}-\\d{{2}}-\\d{{2}})', 1) as date, symbol
                       from read_parquet('{paths.DAY}/*.parquet', filename=true, union_by_name=true)""").df()
    kind = classify(d["symbol"].unique())
    d = d[d["symbol"].map(lambda s: kind[s][0] == "unknown")]          # the rest is placed already
    ss = ShareSansar(delay=1.5)
    html = ss._prime()
    names = {a: b.replace("&amp;", "&") for a, b in re.findall(r'<option value="(\d+)"[^>]*>([^<]+)', html)}
    tried = set()
    while True:
        todo = d[~d["symbol"].isin(known) & ~d["date"].isin(tried)]
        if todo.empty:
            break
        date = todo.groupby("date")["symbol"].nunique().idxmax()
        n = todo.loc[todo["date"] == date, "symbol"].nunique()
        tried.add(date)
        for i, name in names.items():
            _, t = ss.parse_day(ss._request("POST", "/ajaxtodayshareprice", data={"sector": i, "date": date}))
            known.update({s: name for s in t["symbol"] if s not in known})
        f.write_text(json.dumps(known, indent=0, sort_keys=True))
        left = set(d["symbol"]) - set(known)
        print(date, "had", n, "unplaced; left", len(left), flush=True)
        if len(tried) >= 15:
            break
    print("unplaced:", sorted(left)[:60], flush=True)


if __name__ == "__main__":
    globals()[sys.argv[1]]()
