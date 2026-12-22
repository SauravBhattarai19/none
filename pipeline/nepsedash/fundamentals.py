"""Latest-quarter fundamentals: one set of names for every sector, a fair-value range,
and five scores compared with the share's own sector.

ShareSansar gives only the newest quarter, so growth needs four saved quarters and stays
empty until then. Nothing here can be backtested yet, and the site says so.
"""
import json
import re

import numpy as np
import pandas as pd

from . import paths

FIELDS = {   # first match wins; order matters
    "eps": r"^(Basic )?Earnings? Per Share", "bvps": r"^Net ?worth Per Share", "roe": r"^Return on Equity", "roa": r"^Return on Assets",
    "npl": r"^Non-Performing", "car": r"^Capital fund to RWA", "tier1": r"^Tier I ", "cover": r"^Total Loan loss provision", "cd": r"^Credit to Deposit",
    "base_rate": r"^Base Rate", "cost_funds": r"^Cost of Funds", "solvency": r"^Solvency", "current": r"^Current Ratio",
    "profit": r"^(Net )?Profit(/\(Loss\))? for the|^Net Profit$|^Net Profit/\(Loss\)", "premium": r"^(Gross|Total) Earned Premium|^Gross Premium$",
    "net_premium": r"^Net Earned Premium", "claims": r"^Net Benefits and Claims|^Net Claims", "sales_power": r"^Income from Sales of Elec",
    "paid_up": r"^(Paid Up|Share) Capital", "reserve": r"^Reserves?( & Surplus)?$", "debt": r"^Loans & Long", "loans": r"^Loans? and advances to custom",
    "deposits": r"^Deposits from customers", "nii": r"^Net interest income", "outstanding": r"^No\. of Outstanding",
}
LENDERS = {"Commercial Banks", "Development Banks", "Finance", "Microfinance"}
INSURERS = {"Life Insurance", "Non-Life Insurance"}


def quarter_key(period):
    m = re.search(r"(\d).*?(\d{4})", period or "")
    return (int(m.group(2)), int(m.group(1))) if m else (0, 0)


def load(symbols):
    rows = {}
    for s in symbols:
        qs = []
        for f in (paths.FUND / s).glob("*.json"):
            q = json.loads(f.read_text())
            it = q["items"]
            r = {}
            for k, pat in FIELDS.items():
                hit = next((n for n in it if re.search(pat, n, re.I)), None)
                if hit is not None:
                    r[k] = it[hit]
            r["period"], r["key"] = q["period"], quarter_key(q["period"])
            qs.append(r)
        if qs:
            qs.sort(key=lambda r: r["key"])
            last = qs[-1]
            before = next((q for q in qs if q["key"] == (last["key"][0] - 1, last["key"][1])), None)
            if before and before.get("eps") and before["eps"] > 0 and last.get("eps") is not None:
                last["eps_growth"] = last["eps"] / before["eps"] - 1
            last["quarters"] = len(qs)
            rows[s] = last
    return pd.DataFrame.from_dict(rows, orient="index").drop(columns="key", errors="ignore")


def listed_shares(symbols):
    out = {}
    for s in symbols:
        f = paths.ACTIONS / f"{s}.json"
        if f.exists():
            info = json.loads(f.read_text())["info"]
            m = re.search(r"[\d,.]+", (info.get("facts") or {}).get("Listed Shares", ""))
            out[s] = (float(m.group(0).replace(",", "")) if m else np.nan, re.sub(r"\s*\(.*?\)\s*$", "", info.get("name") or s))
    return pd.DataFrame.from_dict(out, orient="index", columns=["shares", "name"])


def _pct(s, group, up=True):
    """Percentile 0-100 inside the sector; the whole market when a sector has under 6 values."""
    s = s.astype(float)
    a = s.groupby(group).rank(pct=True, ascending=up) * 100
    n = s.groupby(group).transform("count")
    return a.where(n >= 6, s.rank(pct=True, ascending=up) * 100)


def build(price, sector, strength, div, today):
    """price, sector, strength: Series by symbol. Returns one row per share."""
    d = load(price.index).reindex(price.index)
    for k in list(FIELDS) + ["eps_growth"]:
        d[k] = pd.to_numeric(d[k], errors="coerce") if k in d else np.nan
    d["sector"], d["price"] = sector, price
    shares = listed_shares(price.index).reindex(price.index)
    d["name"], d["shares"] = shares["name"], shares["shares"]
    d["mcap"] = d["shares"] * d["price"]
    d["bvps"] = d["bvps"].where(d["bvps"] > 0)
    d["pe"], d["pb"] = d["price"] / d["eps"].where(d["eps"] > 0), d["price"] / d["bvps"]
    d["roe"] = d["roe"].fillna(100 * d["eps"] / d["bvps"])
    d["claims_ratio"] = 100 * d["claims"] / d["net_premium"].where(d["net_premium"] > 0)
    d["debt_equity"] = d["debt"] / (d["paid_up"] + d["reserve"].fillna(0))
    y = div[div["book_close"].notna()]
    recent = y[(y["book_close"] <= today) & (y["book_close"] > today - pd.Timedelta(days=365))].groupby("symbol")["cash"].sum()
    five = y[(y["book_close"] <= today) & (y["book_close"] > today - pd.Timedelta(days=5 * 365))]
    known = d["name"].notna()                              # company page read at least once; otherwise missing, not zero
    d["cash_yield"] = (100 * recent.reindex(d.index) / d["price"]).fillna(0).where(known)
    d["paid_years"] = five[(five["cash"] + five["bonus"]) > 0].groupby("symbol")["year"].nunique().reindex(d.index).fillna(0).clip(upper=5).where(known)

    # ---- fair value: three textbook methods, shown as a range
    ok = d["pe"].between(1, 200)
    sector_pe = d["pe"].where(ok).groupby(d["sector"]).median()
    n_pe = d["pe"].where(ok).groupby(d["sector"]).count()
    d["sector_pe"] = d["sector"].map(sector_pe.where(n_pe >= 5))
    d["sector_pb"] = d["sector"].map(d["pb"].groupby(d["sector"]).median())
    d["fv_pe"] = d["sector_pe"] * d["eps"].where(d["eps"] > 0)
    d["fv_graham"] = np.sqrt(22.5 * d["eps"].where(d["eps"] > 0) * d["bvps"])
    d["fv_pb"] = np.nan
    for _, g in d.groupby("sector"):
        x, z = g["roe"].clip(-20, 40), np.log(g["pb"])
        k = x.notna() & np.isfinite(z)
        if k.sum() >= 8:
            from scipy.stats import theilslopes
            slope, icpt, *_ = theilslopes(z[k], x[k])
            d.loc[g.index[k], "fv_pb"] = np.exp(icpt + max(slope, 0) * x[k]) * g["bvps"][k]
    fv = d[["fv_pe", "fv_pb", "fv_graham"]]
    many = fv.notna().sum(axis=1) >= 2
    d["fv_low"], d["fv_mid"], d["fv_high"] = fv.min(axis=1).where(many), fv.median(axis=1).where(many), fv.max(axis=1).where(many)

    # ---- five scores, 0-100, within the sector
    g = d["sector"]
    mean = lambda *a: pd.concat(a, axis=1).mean(axis=1)  # noqa: E731
    d["s_value"] = mean(_pct(d["pe"].fillna(d["pe"].max() * 2).where(d["eps"].notna()), g, False), _pct(d["pb"], g, False))
    d["s_profit"] = mean(_pct(d["roe"], g), _pct(d["roa"], g))
    lend, ins = g.isin(LENDERS), g.isin(INSURERS)
    d["s_health"] = mean(_pct(d["car"], g), _pct(d["npl"], g, False), _pct(d["cover"], g)).where(lend)
    d.loc[ins, "s_health"] = mean(_pct(d["solvency"], g), _pct(d["claims_ratio"], g, False))[ins]
    rest = ~lend & ~ins
    d.loc[rest, "s_health"] = mean(_pct(d["debt_equity"], g, False), _pct(d["current"], g))[rest]
    d["s_dividend"] = mean(_pct(d["cash_yield"], g), 20 * d["paid_years"]).where(d["eps"].notna())
    d["s_growth"] = _pct(d["eps_growth"], g)
    d["s_strength"] = 100 * strength
    d["quality"] = d[["s_profit", "s_health", "s_dividend"]].mean(axis=1).where(d["eps"].notna())
    return d


# what the Investor page shows per sector: key, label, unit, higher is better
METRICS = {
    "lender": [("npl", "Bad loans (NPL)", "%", False), ("car", "Capital adequacy", "%", True), ("cd", "Credit to deposit", "%", None),
               ("cover", "Provision cover", "%", True), ("cost_funds", "Cost of funds", "%", False), ("base_rate", "Base rate", "%", False)],
    "insurer": [("solvency", "Solvency", "x", True), ("claims_ratio", "Claims / premium", "%", False), ("roe", "Return on equity", "%", True), ("roa", "Return on assets", "%", True)],
    "other": [("debt_equity", "Debt / equity", "x", False), ("current", "Current ratio", "x", True), ("roe", "Return on equity", "%", True), ("roa", "Return on assets", "%", True)],
}
# Nepal Rastra Bank limits, only where a source was found. Development banks differ by class (10 or 11), so none is drawn.
# Capital: kathmandupost.com/money/2017/05/16 (2017; recheck against the current Unified Directive).
# Credit to deposit: "should not exceed 90%", NRB key financial indicators, Chaitra 2082.
LIMITS = {("car", "Commercial Banks"): 11.0, ("car", "Finance"): 11.0, ("car", "Microfinance"): 8.0, ("cd", "Commercial Banks"): 90.0, ("cd", "Development Banks"): 90.0}


def group(sector):
    return "lender" if sector in LENDERS else "insurer" if sector in INSURERS else "other"
