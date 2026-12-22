"""Raw market tables -> one validated, adjusted daily table (clean/daily.parquet).

What it repairs (each repair is counted in clean/quality.json)
  * missing days: filled from the repository's older per-company CSVs
  * high below low, or close outside the day's range: range widened to include the close
  * opens before 2018-02-19: ShareSansar stored the previous close there, so the
    column is marked unreliable and candle theories don't use those years
  * bonus and right shares: older prices are scaled so a book closure is not a crash.
    From 2018-02-19 the site's own adjusted change gives the factor; before that a
    move beyond the 10% daily limit can only be an adjustment.
  * cash dividends: a second series (tr) adds them back, after 5% tax, for backtests
"""
import json
import re

import duckdb
import numpy as np
import pandas as pd
import pandera.pandas as pa

from . import paths
from .rules import rules

OPEN_OK = pd.Timestamp("2018-02-19")
KIND = {"Promoter Share": "promoter", "Mutual Fund": "fund", "Corporate Debentures": "debt",
        "Government Bonds": "debt", "Preference Share": "preference"}
SECTOR = {"Commercial Bank": "Commercial Banks", "Development Bank": "Development Banks", "Hotel & Tourism": "Hotels & Tourism",
          "Manufacturing and Processing": "Manufacturing", "Non-Life Insurance": "Non-Life Insurance"}
OLD_SECTOR = {"Hydro Power": "Hydropower", "Non Life Insurance": "Non-Life Insurance", "Hotels And Tourism": "Hotels & Tourism",
              "Manufacturing And Processing": "Manufacturing"}

SCHEMA = pa.DataFrameSchema({
    "date": pa.Column("datetime64[ns]", coerce=True),
    "symbol": pa.Column(str),
    "o": pa.Column(float, pa.Check.gt(0)), "h": pa.Column(float, pa.Check.gt(0)),
    "l": pa.Column(float, pa.Check.gt(0)), "c": pa.Column(float, pa.Check.gt(0)),
    "vwap": pa.Column(float, pa.Check.gt(0)), "tr": pa.Column(float, pa.Check.gt(0)),
    "v": pa.Column(float, pa.Check.ge(0)), "t": pa.Column(float, pa.Check.ge(0)),
}, checks=[
    pa.Check(lambda d: d["h"] >= d["l"] * (1 - 1e-9), error="high below low"),
    pa.Check(lambda d: (d["c"] <= d["h"] * (1 + 1e-9)) & (d["c"] >= d["l"] * (1 - 1e-9)), error="close outside range"),
    pa.Check(lambda d: ~d.duplicated(["symbol", "date"]), error="repeated date"),
], strict=False)


def load_raw():
    con = duckdb.connect()
    day = con.sql(f"""
        select regexp_extract(filename, '(\\d{{4}}-\\d{{2}}-\\d{{2}})', 1) as date, symbol, open, high, low, close,
               vwap, volume, turnover, trades, prev_close, pct
        from read_parquet('{paths.DAY}/*.parquet', filename=true, union_by_name=true)
        where close > 0""").df()
    old = con.sql(f"""
        select cast(published_date as varchar) as date, regexp_extract(filename, '([^/]+)\\.csv$', 1) as symbol,
               open, high, low, close, traded_quantity as volume, traded_amount as turnover, per_change as pct
        from read_csv('{paths.REPO}/data/company-wise/*.csv', filename=true, union_by_name=true, nullstr='nan')
        where close > 0 and published_date >= '2011-01-01'""").df()
    old = old.drop_duplicates(["date", "symbol"], keep="last")
    have = set(day["date"])
    # a day table is complete, so older files only fill whole missing days
    fill = old[~old["date"].isin(have)]
    day["src"], fill = 0, fill.assign(src=1)
    df = pd.concat([day, fill], ignore_index=True)
    df["date"] = pd.to_datetime(df["date"]).astype("datetime64[ns]")
    return df.sort_values(["symbol", "date"]).drop_duplicates(["symbol", "date"], keep="last").reset_index(drop=True), old


def site_sectors():
    """symbol -> ShareSansar's own sector name, from its sector filter and from each company page."""
    f = paths.RAW / "sectors.json"
    out = json.loads(f.read_text()) if f.exists() else {}
    for a in paths.ACTIONS.glob("*.json"):
        name = json.loads(a.read_text())["info"].get("sector")
        if name:
            out.setdefault(a.stem, name)
    return out


def from_name(name):
    """Sector from a company's registered name, or None. For delisted companies: the site files them
    under "Merged", a label only known years later, which no test may see."""
    n = re.sub(r"\(.*?\)", " ", (name or "").split("|")[0].lower())
    for pattern, sector in ((r"laghu ?bitta|bittiya sanstha|micro ?(finance|credit)|grameen bikas", "Microfinance"), (r"\blife (insurance|assurance)", "Life Insurance"),
                            (r"re-?insurance", "Others"), (r"insurance", "Non-Life Insurance"), (r"hydro|jal ?vid|power|urja", "Hydropower"),
                            (r"development bank|(bikas|bikash|vikas) bank", "Development Banks"), (r"\bbank\b", "Commercial Banks"),
                            (r"financ|merchant|saving|leasing|capital", "Finance"), (r"hotel|resort|tourism", "Hotels & Tourism")):
        if re.search(pattern, n):
            return sector
    return None


def classify(symbols):
    """symbol -> (kind, sector). Sources in order: the site's own sector filter, the old lists, the symbol's ending."""
    site, names = site_sectors(), {}
    for s, x in list(site.items()):
        if x in ("Merged", "Non Category") and (paths.ACTIONS / f"{s}.json").exists():
            i = json.loads((paths.ACTIONS / f"{s}.json").read_text())["info"]
            names[s] = i.get("name") or i.get("title") or ""
    old = pd.read_csv(paths.REPO / "data" / "sectors.csv").set_index("symbol")["sector"].to_dict()
    kinds = pd.read_csv(paths.REPO / "data" / "security-types.csv").set_index("symbol")["type"].to_dict()
    older = lambda s: OLD_SECTOR.get(old.get(s), old.get(s) if old.get(s) != "Unclassified" else None) or "Others"  # noqa: E731
    out, every = {}, set(symbols)
    for s in symbols:
        name = site.get(s)
        if re.search(r"(PO|P)$", s) and (re.sub(r"PO$", "", s) in every or s[:-1] in every) and name in (None, "Promoter Share"):
            out[s] = ("promoter", "promoter")              # NIMBPO, NICAP...: the promoter class of a listed share
            continue
        if name in ("Merged", "Non Category"):
            fund = kinds.get(s) == "mutual_fund" or re.search(r"\b(fund|scheme|yojana)\b", names.get(s, "").lower())
            kind, sector = "fund" if fund else "equity", from_name(names.get(s)) or older(s)
        elif name:
            kind, sector = KIND.get(name, "equity"), SECTOR.get(name, name)
        else:
            kind = {"mutual_fund": "fund", "debenture": "debt"}.get(kinds.get(s), "equity" if s in kinds else None)
            if kind is None:
                kind = "promoter" if re.search(r"(PO|P)$", s) else "debt" if re.search(r"D\d{2,4}", s) else "unknown"
                if kind == "unknown" and re.fullmatch(r"[A-Z]{2,8}", s):
                    kind = "equity"          # a delisted company without a page: leaving it out would flatter every test
            sector = older(s)
        out[s] = (kind, sector if kind == "equity" else {"fund": "Mutual Funds"}.get(kind, kind))
    return out


def load_actions():
    div, right = [], []
    for f in paths.ACTIONS.glob("*.json"):
        r = json.loads(f.read_text())
        num = lambda x: pd.to_numeric(str(x or 0).replace(",", ""), errors="coerce")  # noqa: E731
        for d in r["dividends"]:
            m = re.match(r"\d{4}-\d{2}-\d{2}", d.get("bookclose_date") or "")
            div.append({"symbol": f.stem, "year": d.get("year"), "bonus": num(d.get("bonus_share")), "cash": num(d.get("cash_dividend")),
                        "announced": d.get("announcement_date") or None, "book_close": m.group(0) if m else None})
        for d in r["rights"]:
            right.append({"symbol": f.stem, "ratio": d.get("ratio_value"), "price": num(d.get("issue_price")),
                          "book_close": d.get("final_date") or None, "opens": d.get("opening_date") or None})
    div = pd.DataFrame(div, columns=["symbol", "year", "bonus", "cash", "announced", "book_close"])
    right = pd.DataFrame(right, columns=["symbol", "ratio", "price", "book_close", "opens"])
    for d, cols in ((div, ("announced", "book_close")), (right, ("book_close", "opens"))):
        for c in cols:
            d[c] = pd.to_datetime(d[c], errors="coerce")
    return div.fillna({"bonus": 0.0, "cash": 0.0}), right


def adjust(df, div):
    """Adds factor (bonus/right), tr_factor (cash dividends too), eff (true % change)."""
    first = df["symbol"] != df["symbol"].shift(1)
    raw = (df["close"] / df["close"].shift(1)).mask(first)
    new_era = df["date"] >= OPEN_OK
    limit = 0.105
    real = (1 + df["pct"] / 100).where(new_era, raw.where((raw - 1).abs() <= limit, 1.0))
    real = real.where(real > 0.2, raw)
    real = real.fillna(raw)
    step = (raw / real).where((raw - real).abs() > 0.002, 1.0).mask(first, 1.0).fillna(1.0)
    df["eff"] = (real - 1).mask(first)
    # cash dividend: first session on or after the book closing
    tax, face = 1 - rules()["dividend_tax"]["percent"] / 100, df["kind"].eq("fund").map({True: 10.0, False: 100.0})
    cash = np.zeros(len(df))
    d = div[(div["cash"] > 0) & div["book_close"].notna()]
    pos = {s: (g.index.to_numpy(), g["date"].to_numpy()) for s, g in df.groupby("symbol", sort=False)}
    for s, day, c in zip(d["symbol"], d["book_close"], d["cash"], strict=True):
        if s in pos:
            idx, dates = pos[s]
            k = np.searchsorted(dates, np.datetime64(day))
            if 0 < k < len(idx) and (dates[k] - np.datetime64(day)) < np.timedelta64(45, "D"):
                cash[idx[k]] += c / 100
    prev = df["close"].shift(1).mask(first)
    yld = (cash * face * tax / prev).fillna(0).clip(0, 0.3)
    df["div_yield_day"] = yld
    rev = lambda s: s[::-1].groupby(df["symbol"][::-1], sort=False).cumprod()[::-1]  # noqa: E731
    f = rev(step)
    df["factor"] = f / step                      # product of later steps
    g = rev(1 / (1 + yld))
    df["tr_factor"] = df["factor"] * (g * (1 + yld))
    return df


def build(until=None):
    paths.ensure()
    df, old = load_raw()
    if until:                      # leave out a session that is still running
        df = df[df["date"] <= pd.Timestamp(until)]
    q = {"rows": int(len(df)), "first": str(df["date"].min().date()), "last": str(df["date"].max().date()),
         "symbols": int(df["symbol"].nunique()), "filled_from_old_files": int(df["src"].sum())}
    # cross-check with the older files
    m = df[df["src"] == 0].assign(d=lambda x: x["date"].dt.strftime("%Y-%m-%d")).merge(
        old[["date", "symbol", "close"]], left_on=["d", "symbol"], right_on=["date", "symbol"], suffixes=("", "_old"))
    q["compared_with_old_files"] = int(len(m))
    q["close_differs"] = int(((m["close"] / m["close_old"] - 1).abs() > 0.001).sum())

    new_era = df["date"] >= OPEN_OK
    prev = df.groupby("symbol")["close"].shift(1)
    q["high_below_low"] = int((df["high"] < df["low"]).sum())
    q["close_outside_range"] = int(((df["close"] > df["high"]) | (df["close"] < df["low"])).sum())
    for c in ("high", "low", "open"):
        df[c] = df[c].where(df[c] > 0, df["close"])
    hi, lo = df[["high", "low", "close"]].max(axis=1), df[["high", "low", "close"]].min(axis=1)
    op = df["open"].where(new_era, prev.fillna(df["open"]).clip(lo, hi))
    df["high"], df["low"] = np.maximum(hi, op), np.minimum(lo, op)
    df["open"] = op
    vw = (df["turnover"] / df["volume"]).where(df["volume"] > 0)
    vw = vw.fillna(df["vwap"]).clip(df["low"], df["high"])
    df["vwap"] = vw.fillna(df["close"])

    cls = classify(df["symbol"].unique())
    df["kind"] = df["symbol"].map(lambda s: cls[s][0])
    df["sector"] = df["symbol"].map(lambda s: cls[s][1])
    div, right = load_actions()
    df = adjust(df, div)
    f = df["factor"]
    out = pd.DataFrame({
        "symbol": df["symbol"], "date": df["date"], "o": df["open"] * f, "h": df["high"] * f, "l": df["low"] * f, "c": df["close"] * f,
        "vwap": df["vwap"] * f, "tr": df["close"] * df["tr_factor"], "tr_vwap": df["vwap"] * df["tr_factor"],
        "v": (df["volume"].fillna(0) / f), "t": df["turnover"].fillna(0), "trades": df["trades"], "raw_close": df["close"],
        "eff": df["eff"], "div": df["div_yield_day"], "kind": df["kind"], "sector": df["sector"]})
    out = SCHEMA.validate(out, lazy=True)
    big = df[(df["factor"] / df.groupby("symbol")["factor"].shift(-1) - 1).abs() > 0.03]
    q |= {"price_adjustments_over_3pct": int(len(big)), "kinds": out.groupby("kind")["symbol"].nunique().to_dict(),
          "stopped_trading": int((out.groupby("symbol")["date"].max() < out["date"].max() - pd.Timedelta(days=60)).sum())}
    from .backfill import write_parquet
    write_parquet(out, paths.CLEAN / "daily.parquet")
    write_parquet(div, paths.CLEAN / "dividends.parquet")
    write_parquet(right, paths.CLEAN / "rights.parquet")
    (paths.CLEAN / "quality.json").write_text(json.dumps(q, indent=1))
    return q


if __name__ == "__main__":
    print(json.dumps(build(), indent=1))
