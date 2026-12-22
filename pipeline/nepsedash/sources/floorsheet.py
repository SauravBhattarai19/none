"""Floorsheet (every trade, with buyer and seller broker) for one day.

Primary: the MIT-licensed nepse-floorsheet-archive repository, which saves NEPSE's
own floorsheet each day (one request). Fallback: Merolagani's date search, 500 rows
a page. Either way the caller checks the day's total against the price table.
The trades stay in the local store; only per-share aggregates are published.
"""
import io
import re
import time

import pandas as pd
import requests

from .sharesansar import UA, SourceError

ARCHIVE = "https://raw.githubusercontent.com/jagdishsah126/nepse-floorsheet-archive/HEAD/Floorsheet/{}.csv"
MERO = "https://merolagani.com/Floorsheet.aspx"
COLS = ["contract", "symbol", "buyer", "seller", "qty", "rate", "amount"]


def _types(df):
    df = df[COLS].copy()
    df["contract"] = pd.to_numeric(df["contract"], errors="coerce").astype("Int64")
    for c in ("buyer", "seller"):
        df[c] = pd.to_numeric(df[c], errors="coerce").astype("Int16")
    for c in ("qty", "rate", "amount"):
        df[c] = pd.to_numeric(df[c].astype(str).str.replace(",", ""), errors="coerce")
    df["symbol"] = df["symbol"].astype(str).str.strip()
    df = df.dropna(subset=["contract", "qty", "rate"])
    return df.drop_duplicates("contract").reset_index(drop=True)


def from_archive(date):
    r = requests.get(ARCHIVE.format(date), timeout=60, headers={"User-Agent": UA})
    if r.status_code == 404:
        return None
    r.raise_for_status()
    df = pd.read_csv(io.StringIO(r.text), dtype=str, usecols=lambda c: c in {
        "contractId", "stockSymbol", "buyerMemberId", "sellerMemberId", "contractQuantity",
        "contractRate", "contractAmount", "businessDate"})
    if df.empty:
        return None
    if not (df["businessDate"].str[:10] == date).all():
        raise SourceError(f"archive file {date} holds other dates")
    df.columns = [{"contractId": "contract", "stockSymbol": "symbol", "buyerMemberId": "buyer",
                   "sellerMemberId": "seller", "contractQuantity": "qty", "contractRate": "rate",
                   "contractAmount": "amount"}.get(c, c) for c in df.columns]
    return _types(df)


def _hidden(html):
    return dict(re.findall(r'<input type="hidden" name="([^"]+)"[^>]*value="([^"]*)"', html))


def _rows(html):
    out = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
        td = [re.sub(r"<[^>]+>|\s+", " ", x).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
        if len(td) == 8 and re.fullmatch(r"\d{6,22}", td[1]):
            out.append(td[1:])
    return out


def from_merolagani(date, delay=1.0, max_pages=400):
    """All pages for one day. date = YYYY-MM-DD."""
    s = requests.Session()
    s.headers["User-Agent"] = UA
    p = "ctl00$ContentPlaceHolder1$"
    y, m, d = date.split("-")
    base = {p + "txtFloorsheetDateFilter": f"{m}/{d}/{y}", p + "txtBuyerBrokerCodeFilter": "",
            p + "txtSellerBrokerCodeFilter": "", p + "ASCompanyFilter$hdnAutoSuggest": "0",
            p + "ASCompanyFilter$txtAutoSuggest": ""}
    html = s.get(MERO, timeout=40).text
    form = _hidden(html) | base | {"__EVENTTARGET": p + "lbtnSearchFloorsheet", "__EVENTARGUMENT": ""}
    html = s.post(MERO, data=form, timeout=60).text
    m = re.search(r"of\s+([\d,]+)\s+records.*?Total pages:\s*(\d+)", re.sub(r"<[^>]+>", " ", html), re.S)
    if not m:
        return None
    total, pages = int(m.group(1).replace(",", "")), int(m.group(2))
    rows = _rows(html)
    pager = re.search(r'name="([^"]*PagerControl\d\$hdnCurrentPage)"', html)
    button = re.search(r'name="([^"]*PagerControl\d\$btnPaging)"', html)
    if pages > 1 and not (pager and button):
        raise SourceError("Merolagani pager not found")
    for n in range(2, min(pages, max_pages) + 1):
        time.sleep(delay)
        form = _hidden(html) | base | {pager.group(1): str(n), button.group(1): "", "__EVENTTARGET": "", "__EVENTARGUMENT": ""}
        html = s.post(MERO, data=form, timeout=60).text
        rows += _rows(html)
    df = _types(pd.DataFrame(rows, columns=COLS))
    if len(df) < total * 0.995:
        raise SourceError(f"Merolagani {date}: got {len(df)} of {total} trades")
    return df


def fetch(date):
    """(trades, source name) or (None, None)."""
    for name, f in (("archive", from_archive), ("merolagani", from_merolagani)):
        try:
            df = f(date)
            if df is not None and len(df):
                return df, name
        except (requests.RequestException, SourceError) as e:
            print(f"floorsheet {name} {date}: {e}", flush=True)
    return None, None
