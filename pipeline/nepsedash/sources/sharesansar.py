"""ShareSansar client: market tables for any past day, index history, quarterly
fundamentals, dividends and rights. One request every DELAY seconds, with retries.

Learnt the hard way
  * /ajaxtodayshareprice only answers POST and needs the page's CSRF token.
  * It returns every security traded that day, including companies that were
    later merged or delisted. That is what makes a survivorship-free history.
  * /company-quarterly-report needs company id, symbol AND sector; it returns
    only the latest quarter.
"""
import io
import json
import re
import time

import pandas as pd
import requests

BASE = "https://www.sharesansar.com"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
DAY_COLUMNS = {
    "Symbol": "symbol", "Conf.": "conf", "Open": "open", "High": "high", "Low": "low", "Close": "close",
    "LTP": "ltp", "VWAP": "vwap", "Vol": "volume", "Prev. Close": "prev_close", "Turnover": "turnover",
    "Trans.": "trades", "Diff": "diff", "Diff %": "pct",
}
REQUIRED = {"Symbol", "Open", "High", "Low", "Close", "Vol", "Prev. Close", "Turnover", "Diff %"}


class SourceError(RuntimeError):
    """The site answered, but not with what we expect (layout change, block)."""


def _text(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html)).replace("&nbsp;", " ").replace("&amp;", "&").strip()


class ShareSansar:
    def __init__(self, delay=2.0, retries=4):
        self.delay, self.retries = delay, retries
        self._last = 0.0
        self._new_session()

    def _new_session(self):
        self.s = requests.Session()
        self.s.headers.update({"User-Agent": UA, "X-Requested-With": "XMLHttpRequest"})
        self.token = None

    def _request(self, method, path, **kw):
        err = None
        for attempt in range(self.retries):
            wait = self._last + self.delay - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                if method == "POST":
                    if not self.token:
                        self._prime()
                    kw.setdefault("data", {})["_token"] = self.token
                    kw["headers"] = {"X-CSRF-Token": self.token, "Referer": BASE + "/today-share-price"}
                r = self.s.request(method, BASE + path, timeout=30, **kw)
                if r.status_code == 200 and "CSRF token mismatch" not in r.text[:300]:
                    return r.text
                err = f"HTTP {r.status_code}"
                if r.status_code == 404:
                    break
            except requests.RequestException as e:
                err = f"{type(e).__name__}: {e}"
            self._new_session()
            time.sleep(3 * 2 ** attempt)
        raise SourceError(f"{method} {path}: {err}")

    def _prime(self):
        html = self.s.get(BASE + "/today-share-price", timeout=30).text
        m = re.search(r'name="_token"[^>]*(?:content|value)="([^"]+)"', html)
        if not m:
            raise SourceError("no CSRF token on /today-share-price")
        self.token = m.group(1)
        return html

    # ------------------------------------------------------------ prices
    @staticmethod
    def parse_day(html):
        """(date shown on the page, table) - an empty table means the market was closed."""
        m = re.search(r"text-org[^>]*>\s*(\d{4}-\d{2}-\d{2})", html)
        try:
            t = pd.read_html(io.StringIO(html))[0]
        except ValueError as e:
            raise SourceError(f"no price table: {e}") from e
        if missing := REQUIRED - set(t.columns):
            raise SourceError(f"price table lost columns {sorted(missing)}")
        t = t[[c for c in DAY_COLUMNS if c in t.columns]].rename(columns=DAY_COLUMNS)
        t = t[~t["symbol"].astype(str).str.startswith("No Record")].copy()
        for c in t.columns.difference(["symbol"]):
            t[c] = pd.to_numeric(t[c].astype(str).str.replace(",", ""), errors="coerce")
        t["symbol"] = t["symbol"].astype(str).str.strip()
        return (m.group(1) if m else None), t.reset_index(drop=True)

    def day(self, date):
        shown, t = self.parse_day(self._request("POST", "/ajaxtodayshareprice", data={"sector": "all_sec", "date": date}))
        if len(t) and shown != date:
            raise SourceError(f"asked for {date}, page shows {shown}")
        return t

    def latest_day(self):
        """What the public page shows now: (date, table)."""
        return self.parse_day(self._request("GET", "/today-share-price"))

    # ------------------------------------------------------------ indices
    def index_history(self, index_id, start, end):
        rows, offset = [], 0
        while True:
            q = f"/index-history-data?draw=1&start={offset}&length=50&index_id={index_id}&from={start}&to={end}"
            d = json.loads(self._request("GET", q))
            rows += d.get("data", [])
            offset += 50
            if offset >= d.get("recordsTotal", 0):
                break
        df = pd.DataFrame(rows)
        if df.empty:
            return df
        df = df.rename(columns={"published_date": "date", "current": "close", "per_change": "pct"})
        for c in ("open", "high", "low", "close", "pct", "turnover"):
            df[c] = pd.to_numeric(df[c].astype(str).str.replace(",", ""), errors="coerce")
        return df[["date", "open", "high", "low", "close", "pct", "turnover"]].drop_duplicates("date").sort_values("date")

    # ------------------------------------------------------------ companies
    def company(self, symbol):
        html = self._request("GET", f"/company/{symbol.lower()}")
        out = {}
        for key in ("companyid", "symbol", "sector"):
            m = re.search(rf'id="{key}"[^>]*>(.*?)<', html, re.S)
            out[key] = _text(m.group(1)) if m else None
        m = re.search(r"<title>(.*?)</title>", html, re.S)
        out["title"] = _text(m.group(1)) if m else None
        m = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.S)
        out["name"] = _text(m.group(1)) if m else None
        pairs = re.findall(r"<t[hd][^>]*>\s*([^<>]{3,40}?)\s*</t[hd]>\s*<td[^>]*>\s*([^<>]*?)\s*</td>", html)
        out["facts"] = {k.strip(" :"): v for k, v in pairs[:40]}
        return out

    def quarterly(self, info):
        html = self._request("POST", "/company-quarterly-report",
                             data={"company": info["companyid"], "symbol": info["symbol"], "sector": info["sector"]})
        rows = [[_text(c) for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", x, re.S)]
                for x in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S)]
        period, items = None, {}
        for r in rows:
            if len(r) != 2:
                continue
            if r[0].startswith("Particulars"):
                period = r[1] if re.search(r"\d", r[1]) else period
                continue
            v = pd.to_numeric(r[1].replace(",", "").replace("%", ""), errors="coerce")
            if pd.notna(v):
                items.setdefault(r[0], float(v))
        return {"period": period, "items": items}

    def _table(self, path, companyid):
        d = json.loads(self._request("POST", path, data={"company": companyid, "draw": 1, "start": 0, "length": 50}))
        return d.get("data", [])

    def dividends(self, companyid):
        return self._table("/company-dividend", companyid)

    def rights(self, companyid):
        return self._table("/company-rightshare", companyid)
