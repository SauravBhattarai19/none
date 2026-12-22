"""Compare what the dashboard shows with an independent source.

    python -m nepsedash.verify [SYMBOL ...]

Prices come from Merolagani's chart feed (we use ShareSansar). Indicators are worked out again here
from their textbook formulas in plain Python, on Merolagani's prices, without TA-Lib.
"""
import datetime as dt
import json
import sys
import time

import requests

from . import paths
from .sources.sharesansar import UA

FEED = "https://merolagani.com/handlers/TechnicalChartHandler.ashx"


def merolagani(sym, days=900):
    end = int(time.time()) + 86400
    r = requests.get(FEED, timeout=60, headers={"User-Agent": UA}, params={
        "type": "get_advanced_chart", "symbol": sym, "resolution": "1D", "rangeStartDate": end - days * 86400, "rangeEndDate": end,
        "from": "", "isAdjust": 1, "currencyCode": "NPR"})
    j = r.json()
    day = [int(dt.datetime.fromtimestamp(t, dt.UTC).strftime("%Y%m%d")) for t in j["t"]]
    return {d: dict(o=o, h=h, l=lo, c=c, v=v) for d, o, h, lo, c, v in zip(day, j["o"], j["h"], j["l"], j["c"], j["v"], strict=True)}


def sma(c, n):
    return sum(c[-n:]) / n


def ema(c, n):
    e = sum(c[:n]) / n
    out = [e]
    for x in c[n:]:
        e += 2 / (n + 1) * (x - e)
        out.append(e)
    return out


def rsi(c, n=14):
    d = [b - a for a, b in zip(c, c[1:], strict=False)]
    up, dn = sum(max(x, 0) for x in d[:n]) / n, sum(max(-x, 0) for x in d[:n]) / n
    for x in d[n:]:
        up, dn = (up * (n - 1) + max(x, 0)) / n, (dn * (n - 1) + max(-x, 0)) / n
    return 100 - 100 / (1 + up / dn)


def atr(h, lo, c, n=14):
    tr = [max(a, p) - min(b, p) for a, b, p in zip(h[1:], lo[1:], c, strict=False)]
    e = sum(tr[:n]) / n
    for x in tr[n:]:
        e = (e * (n - 1) + x) / n
    return e


def check(sym):
    ours = json.loads((paths.SITE_DATA / "s" / f"{sym}.json").read_text())
    b, m = ours["tf"]["D"], merolagani(sym)
    pos = {t: i for i, t in enumerate(b["t"])}
    last = b["t"][-1]
    both = [t for t in b["t"] if t in m][-250:]
    # a constant ratio means the other source has already scaled its history for a bonus that isn't effective yet
    ratio = sorted(b["c"][pos[t]] / m[t]["c"] for t in both)
    k0 = ratio[len(ratio) // 2]
    scaled = abs(k0 - 1) > 0.01 and ratio[-1] / ratio[0] - 1 < 0.002
    if scaled:
        m = {t: {k: x * (1 if k == "v" else k0) for k, x in q.items()} for t, q in m.items()}
    diff = {k: sum(abs(b[k][pos[t]] / m[t][k] - 1) > 0.002 for t in both) for k in "ohlc"}
    miss = sum(1 for t in list(m)[-250:] if t not in pos and t <= last)
    days = [t for t in m if t <= last]
    h, lo, c = ([m[t][k] for t in days] for k in "hlc")
    e12, e26 = ema(c, 12), ema(c, 26)
    n = min(len(e12), len(e26))
    macd = [x - y for x, y in zip(e12[-n:], e26[-n:], strict=True)]
    mid, sd = sma(c, 20), (sum((x - sma(c, 20)) ** 2 for x in c[-20:]) / 20) ** 0.5
    mine = {"Close": (b["c"][-1], c[-1]), "50-day average": (b["ma1"][-1], sma(c, 50)), "200-day average": (b["ma3"][-1], sma(c, 200)), "RSI 14": (b["rsi"][-1], rsi(c)),
            "MACD": (b["macd"][-1], macd[-1]), "MACD signal": (b["macds"][-1], ema(macd, 9)[-1]), "Upper band": (b["bbu"][-1], mid + 2 * sd), "ATR 14": (b["atr"][-1], atr(h, lo, c))}
    return {"sector": ours["sector"], "last": last, "days": len(both), "price_diffs": diff, "missing": miss, "values": mine, "scaled": k0 if scaled else None}


if __name__ == "__main__":
    for s in sys.argv[1:] or ["NABIL", "GVL", "SHIVM", "NLIC", "CBBL"]:
        r = check(s)
        print(f"\n{s} ({r['sector']}), {r['last']}: {r['days']} days compared, prices off by more than 0.2%: {r['price_diffs']}, days we lack: {r['missing']}")
        if r["scaled"]:
            print(f"  Merolagani divides every price by {r['scaled']:.3f} (a bonus it applied early); compared after undoing that")
        for k, (a, x) in r["values"].items():
            print(f"  {k:<16}{a:>12.3f}{x:>12.3f}   {'ok' if abs(a - x) <= max(0.005 * abs(x), 0.06) else 'DIFFERENT'}")
