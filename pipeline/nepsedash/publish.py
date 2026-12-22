"""Writes the small JSON files the website reads (web/public/data). No raw trades, no holdings."""
import datetime as dt
import json
import math
import shutil
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import talib

from . import bars, evaluate, fundamentals, levels, marketmodels, paths, rotation
from .rules import _asof, rules, side_cost
from .theories import PARAMS, THEORIES, candle_signals, indicators

KEEP_BARS = {"D": 1200, "W": 800, "M": 200}
IDS = list(THEORIES)
TREND = [k for k in IDS if THEORIES[k][1] == "Trend"]


def clean(x, nd=4):
    """JSON-safe: no NaN, short numbers."""
    if isinstance(x, dict):
        return {str(k): clean(v, nd) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v, nd) for v in x]
    if isinstance(x, (np.ndarray, pd.Series, pd.Index)):
        return clean(x.tolist(), nd)
    if isinstance(x, (np.bool_, bool)):
        return bool(x)
    if isinstance(x, (np.integer, int)):
        return int(x)
    if isinstance(x, (float, np.floating)):
        return None if not math.isfinite(x) else (int(x) if float(x).is_integer() and abs(x) < 1e15 else round(float(x), nd))
    if isinstance(x, (pd.Timestamp, dt.date)):
        return str(x)[:10]
    return x


def write(name, obj, nd=4):
    f = paths.SITE_DATA / name
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(clean(obj, nd), separators=(",", ":"), allow_nan=False))
    tmp.replace(f)


def ymd(index):
    return [int(d.strftime("%Y%m%d")) for d in index]


def sig(a, n=5):
    """Round to n significant digits: prices from 9 to 9,000 stay exact enough."""
    a = np.asarray(a, float)
    with np.errstate(divide="ignore", invalid="ignore"):
        mag = np.where((a != 0) & np.isfinite(a), n - 1 - np.floor(np.log10(np.abs(a))), 0)
    f = 10.0 ** np.clip(mag, 0, 6)
    return np.round(a * f) / f


def segments(state, keys):
    """[[first bar, last bar], ...] where the state is on."""
    s = np.r_[False, state, False].astype(int)
    a, b = np.flatnonzero(np.diff(s) == 1), np.flatnonzero(np.diff(s) == -1) - 1
    return [[keys[i], keys[j]] for i, j in zip(a, b, strict=True)]


def share_bars(m, sym, tf, g):
    b = bars.resample(g, tf)
    I = indicators(b, tf) if len(b) > 2 else {}
    n = KEEP_BARS[tf]
    key = bars.period_key(b.index, tf)
    at = pd.Series(ymd(b.index), index=key)
    cut = b.index[-n:]
    keep = set(ymd(cut))
    out = {"t": ymd(cut), "v": sig(b["v"].to_numpy()[-n:], 4)}
    for k in "ohlc":
        out[k] = sig(b[k].to_numpy()[-n:])
    for k in ("ma1", "ma2", "ma3", "bbu", "bbl", "st"):
        out[k] = sig(I[k][-n:]) if k in I else []
    out["st_up"] = [int(x) for x in I["st_up"][-n:]] if I else []
    for k in ("rsi", "macd", "macds", "atr"):
        out[k] = np.round(np.asarray(I[k][-n:], float), 3) if k in I else []
    h, l, c, v = (b[k].to_numpy(float) for k in "hlcv")
    atr = float(I["atr"][-1]) if I and np.isfinite(I["atr"][-1]) else float("nan")
    out["levels"] = levels.levels(h, l, float(c[-1]), atr, k={"D": 5, "W": 3, "M": 2}[tf], bars={"D": 250, "W": 104, "M": 60}[tf])
    out["profile"] = levels.profile(h, l, v, PARAMS[tf]["profile"])
    if I:
        out["poc"], out["vah"], out["val"] = I["poc"][-1], I["vah"][-1], I["val"][-1]
    hold = {}
    P = m.periods[tf]
    here = at.reindex(P).ffill()
    for t in IDS:
        s = m.states[tf].get(t)
        if s is None or not s[sym].any():
            continue
        ok = here.notna().to_numpy()
        seg = segments(s[sym].to_numpy()[ok], [int(x) for x in here[ok]])
        seg = [x for x in seg if x[1] >= out["t"][0]] if out["t"] else []
        if seg:
            hold[t] = seg
    out["hold"] = hold
    out["patterns"] = [[p[0], *(int(at[k]) for k in p[1:4]), round(p[4], 2)] for p in m.pats[tf].get(sym, [])
                       if all(k in at.index for k in p[1:4]) and int(at[p[3]]) in keep][-12:]
    if len(b) > 30:
        up, dn = candle_signals(*(b[k].to_numpy(float) for k in "ohlc"))
        tt = ymd(b.index)
        out["candles"] = [[tt[i], 1 if up[i] else -1] for i in range(max(0, len(b) - 120), len(b)) if up[i] != dn[i]]
    return out


def forming(m):
    return {tf: not bool(bars.is_closed(m.cal[-1], tf)) for tf in bars.TIMEFRAMES}


def risk(px, bench):
    r = px.pct_change(fill_method=None).tail(230)
    b = bench.pct_change(fill_method=None).tail(230)
    var = b.var()
    beta = r.apply(lambda x: x.cov(b)) / var
    y = px.tail(230)
    return pd.DataFrame({"vol": r.std() * 230 ** 0.5, "beta": beta, "maxdd": (y / y.cummax() - 1).min(), "var95": r.quantile(0.05), "obs": r.count()})


def broker_flows(m):
    """Per share and range: net buyers and sellers with their average price; and the daily concentration."""
    if not (paths.CLEAN / "broker_daily.parquet").exists():
        return {}, None
    b = pd.read_parquet(paths.CLEAN / "broker_daily.parquet")
    b = b[b["symbol"].isin(m.syms)]
    last = b["date"].max()
    out = {}
    for k in ("1W", "1M", "3M", "6M", "1Y"):
        w = b[b["date"] > rotation.range_start(last, k)]
        g = w.groupby(["symbol", "broker"])[["bought", "sold", "buy_amt", "sell_amt"]].sum().reset_index()
        g["net"] = g["bought"] - g["sold"]
        vol = g.groupby("symbol")["bought"].sum()
        for sym, x in g.groupby("symbol"):
            x = x.sort_values("net", ascending=False)
            buy, sell = x[x["net"] > 0].head(5), x[x["net"] < 0].tail(5).iloc[::-1]
            v = vol[sym]
            if not v:
                continue
            out.setdefault(sym, {})[k] = {
                "buy": [[int(a), int(n), round(ba / bo, 1)] for a, n, ba, bo in zip(buy["broker"], buy["net"], buy["buy_amt"], buy["bought"], strict=True)],
                "sell": [[int(a), int(n), round(sa / so, 1)] for a, n, sa, so in zip(sell["broker"], sell["net"], sell["sell_amt"], sell["sold"], strict=True)],
                "vol": int(v), "score": round(float((buy["net"].sum() + sell["net"].sum()) / v), 3)}
    return out, last


def breadth(m, tf, n=320):
    key = bars.period_key(m.cal, tf)
    c = m.px["c"].groupby(key).last()
    P = PARAMS[tf]
    ok = m.elig.groupby(key).last()
    f = lambda k: ((c > c.rolling(k, min_periods=k).mean()) & ok).sum(axis=1) / ok.sum(axis=1).clip(lower=1)  # noqa: E731
    chg = c.pct_change(fill_method=None)
    traded = m.px["c"].notna().groupby(key).any()
    up, dn = ((chg > 0) & traded).sum(axis=1), ((chg < 0) & traded).sum(axis=1)
    y = P["year"]
    hi, lo = ((c >= c.rolling(y, min_periods=y // 2).max()) & traded).sum(axis=1), ((c <= c.rolling(y, min_periods=y // 2).min()) & traded).sum(axis=1)
    end = pd.Series(m.cal, index=key).groupby(level=0).last()
    return {"t": ymd(end.iloc[-n:]), "fast": f(P["fast"]).iloc[-n:].round(4), "slow": f(P["slow"]).iloc[-n:].round(4), "up": up.iloc[-n:], "down": dn.iloc[-n:],
            "hi": hi.iloc[-n:], "lo": lo.iloc[-n:], "names": [P["fast"], P["slow"]]}


def strength_gauge(m, index):
    """0-100 mean of four plain readings, so the needle can be explained."""
    c, e = index["close"].ffill(), m.elig
    px = m.px["c"].ffill(limit=5)
    above = lambda k: float(((px > px.rolling(k).mean()) & e).iloc[-1].sum() / max(1, e.iloc[-1].sum()) * 100)  # noqa: E731
    d = (c / c.rolling(200).mean() - 1).tail(1150)
    t, chg = m.px["t"].fillna(0).tail(20), m.px["eff"].tail(20)
    parts = {"NEPSE vs its 200-day average": float((d <= d.iloc[-1]).mean() * 100), "Shares above their 50-day average": above(50),
             "Shares above their 200-day average": above(200), "Money going into rising shares (20 days)": float(t.where(chg > 0, 0).to_numpy().sum() / t.to_numpy().sum() * 100)}
    return {"value": float(np.mean(list(parts.values()))), "parts": parts}


def regime_now(ic, first):
    lab = marketmodels.label(ic)
    change = np.flatnonzero((lab != lab.shift()).to_numpy())[-1]
    h = lab.iloc[200:]                          # the 200-day average needs 200 sessions
    return {"label": lab.iloc[-1], "since": lab.index[change], "history": {"t": ymd(h.index), "v": h.map({"bull": 1, "sideways": 0, "bear": -1}).tolist()},
            "after20": marketmodels.after(ic, lab, pd.Timestamp(first))}


def publish(m, results, now=None):
    """results: dict with 'badges' (evaluate output), 'bench', 'curves', 'models', ... from the weekly job."""
    today = m.cal[-1]
    if paths.SITE_DATA.exists():
        shutil.rmtree(paths.SITE_DATA)          # generated folder, ignored by git
    last_seen = m.px["c"].apply(lambda s: s.last_valid_index())
    act = [s for s in m.syms if last_seen[s] >= today - pd.Timedelta(days=30)]
    c = m.px["c"].ffill()
    price, sector = m.px["c"].ffill().iloc[-1][act], pd.Series(m.sector)[act]
    index = m.index
    div, right = pd.read_parquet(paths.CLEAN / "dividends.parquet"), pd.read_parquet(paths.CLEAN / "rights.parquet")
    rs = m.extras["D"]["rs_rank"].iloc[-1].reindex(act)
    F = fundamentals.build(price, sector, rs, div, today)
    R = rotation.range_returns(c[act], today)
    K = risk(m.px["tr"].ffill()[act], index["close"].ffill())
    flows, flow_date = broker_flows(m)
    names = json.loads((paths.RAW / "brokers.json").read_text()) if (paths.RAW / "brokers.json").exists() else {}
    badges = results["badges"]
    turn20 = m.px["t"].fillna(0).tail(20).mean()
    chg = m.px["eff"].iloc[-1]
    form = forming(m)
    # the session on which each timeframe's last finished bar closed
    closed = {tf: m.cal[np.flatnonzero(m.view[tf] == m.view[tf][-1])[0]] for tf in bars.TIMEFRAMES}
    elig = m.elig.iloc[-1]

    per_tf, signals, record = {}, [], []
    for tf in bars.TIMEFRAMES:
        i = int(m.view[tf][-1])                     # last finished bar
        S, X = m.states[tf], m.extras[tf]
        on = {t: S[t].iloc[i] for t in S}
        new = {t: S[t].iloc[i] & ~S[t].iloc[i - 1] for t in S}
        trend = pd.DataFrame({t: on[t] for t in TREND}).mean(axis=1)
        pat = m.extras[tf]
        per_tf[tf] = {"trend": trend, "on": on, "new": new, **{k: X[k].iloc[i] for k in ("near_high", "vol_ratio", "adx", "cmf", "rs_rank") if k in X},
                      "accum": X["accum"].iloc[i] if "accum" in X else None, "tight": pat["tight"].iloc[i]}
        for t in S:
            b = badges.get(f"{t}|{tf}", {}).get("badge")
            for s in new[t].index[new[t]] if b in ("proven", "weak") else ():
                if s in act and elig[s]:
                    record.append({"date": str(closed[tf])[:10], "timeframe": tf, "theory": t, "symbol": s, "badge": b, "price": round(float(m.px["c"][s].ffill()[closed[tf]]), 2)})
                    if b == "proven":
                        signals.append({"s": s, "tf": tf, "theory": t, "date": closed[tf], "price": record[-1]["price"]})

    # ------------------------------------------------ one file per share
    groups = {s: g.set_index("date")[["o", "h", "l", "c", "v", "t"]] for s, g in m.long.groupby("symbol") if s in set(act)}
    atr, rsi = {}, {}
    act_div = {s: g for s, g in div.groupby("symbol")}
    act_right = {s: g for s, g in right.groupby("symbol")}
    for s in act:
        tfs = {tf: share_bars(m, s, tf, groups[s]) for tf in bars.TIMEFRAMES}
        for tf in tfs:
            atr[s, tf] = next((x for x in reversed(np.asarray(tfs[tf]["atr"], float).tolist()) if np.isfinite(x)), np.nan) if len(tfs[tf]["atr"]) else np.nan
            rsi[s, tf] = float(tfs[tf]["rsi"][-1]) if len(tfs[tf]["rsi"]) else np.nan
        f = F.loc[s]
        gname = fundamentals.group(f["sector"])
        med = F[F["sector"] == f["sector"]]
        d = act_div.get(s)
        rr = act_right.get(s)
        q = paths.FUND / s
        acc = m.extras["D"]["accum"][s].dropna().tail(250) if "accum" in m.extras["D"] else None
        write(f"s/{s}.json", {
            "s": s, "name": f["name"], "sector": f["sector"], "tf": tfs, "flows": flows.get(s, {}),
            "accum": {"t": ymd(acc.index), "v": acc.round(3)} if acc is not None and len(acc) else None,
            "metrics": [{"k": k, "label": lab, "unit": u, "up": up, "line": fundamentals.LIMITS.get((k, f["sector"])), "v": f.get(k), "med": med[k].median() if k in med else None}
                        for k, lab, u, up in fundamentals.METRICS[gname]],
            "dividends": [{"y": r.year, "b": r.bonus, "c": r.cash, "d": r.book_close if pd.notna(r.book_close) else None} for r in d.sort_values("year").itertuples()] if d is not None else [],
            "rights": [{"r": r.ratio, "d": (r.book_close if pd.notna(r.book_close) else r.opens) if pd.notna(r.opens) or pd.notna(r.book_close) else None, "p": r.price} for r in rr.itertuples()] if rr is not None else [],
            "quarters": len(list(q.glob("*.json"))) if q.exists() else 0,
        })

    # ------------------------------------------------ the table behind the screener, heatmap and portfolio
    spark = c[act].tail(60).iloc[::3]
    rows = []
    for s in act:
        f, k = F.loc[s], K.loc[s]
        rows.append({
            "s": s, "n": f["name"], "sec": f["sector"], "p": float(price[s]), "chg": chg[s], "traded": bool(last_seen[s] == today), "last": last_seen[s], "liq": bool(elig[s]),
            "mcap": f["mcap"], "t20": turn20[s], "ret": R.loc[s].round(4).tolist(), "spark": sig((spark[s] / spark[s].bfill().iloc[0] * 100).to_numpy(), 4),
            **{x: f[x] for x in ("eps", "pe", "pb", "bvps", "roe", "roa", "npl", "car", "cd", "solvency", "cash_yield", "paid_years", "fv_low", "fv_mid", "fv_high", "fv_pe", "fv_pb",
                                 "fv_graham", "sector_pe", "sector_pb", "quality", "s_value", "s_profit", "s_health", "s_dividend", "s_growth", "s_strength", "period")},
            "vol": k["vol"], "beta": k["beta"], "dd": k["maxdd"], "var": k["var95"], "obs": int(k["obs"]),
            "tf": {tf: {"tr": per_tf[tf]["trend"][s], "rsi": round(rsi[s, tf], 1), "atr": round(atr[s, tf] / float(price[s]), 4),
                        "hi": per_tf[tf]["near_high"][s], "vr": per_tf[tf]["vol_ratio"][s], "adx": per_tf[tf]["adx"][s], "cmf": per_tf[tf]["cmf"][s], "rs": per_tf[tf]["rs_rank"][s],
                        "acc": per_tf[tf]["accum"][s] if per_tf[tf]["accum"] is not None else None, "sq": bool(per_tf[tf]["tight"][s] == 1),
                        "on": [IDS.index(t) for t in per_tf[tf]["on"] if per_tf[tf]["on"][t][s]], "new": [IDS.index(t) for t in per_tf[tf]["new"] if per_tf[tf]["new"][t][s]]}
                   for tf in bars.TIMEFRAMES}})
    write("stocks.json", {"ranges": list(rotation.RANGES), "theories": IDS, "rows": rows}, 4)
    for x in signals:
        x["atr"] = atr[x["s"], x["tf"]]
    write("signals.json", {"rows": signals})

    # ------------------------------------------------ market
    sp = rotation.sector_prices(m.cal)
    sr = rotation.range_returns(sp, today)
    ic = index["close"].ffill()
    ix = {}
    for tf in bars.TIMEFRAMES:
        g = index.rename(columns={"open": "o", "high": "h", "low": "l", "close": "c", "turnover": "v"})[["o", "h", "l", "c", "v"]].dropna().assign(t=0.0)
        b = bars.resample(g, tf)
        n, P, cc = KEEP_BARS[tf], PARAMS[tf], b["c"].to_numpy(float)
        ix[tf] = {"t": ymd(b.index[-n:]), **{k: np.round(b[k].to_numpy(float)[-n:], 2) for k in "ohlc"}, "v": sig(b["v"].to_numpy(float)[-n:], 4),
                  "ma1": np.round(talib.SMA(cc, P["fast"])[-n:], 2), "ma3": np.round(talib.SMA(cc, P["slow"])[-n:], 2)}
    write("market.json", {
        "index": ix, "index_ret": rotation.range_returns(ic.to_frame("n"), today).loc["n"].to_dict(), "chg": float(ic.iloc[-1] / ic.iloc[-2] - 1),
        "breadth": {tf: breadth(m, tf) for tf in bars.TIMEFRAMES}, "gauge": strength_gauge(m, index),
        "sectors": [{"n": s, "ret": sr.loc[s].tolist(), "t": float(turn20[[x for x in act if sector[x] == s]].sum()),
                     "above": float(m.states["D"]["faber"].iloc[-1][[x for x in act if sector[x] == s]].mean()), "count": int((sector == s).sum())} for s in sp],
        "rrg": {tf: rotation.rrg(sp, ic, tf) for tf in bars.TIMEFRAMES},
        "months": _months(sp, ic), "turnover": {"t": ymd(m.cal[-250:]), "v": sig(index["turnover"].tail(250).to_numpy(), 4)},
        "adv": int((chg[act] > 0).sum()), "dec": int((chg[act] < 0).sum()), "same": int((chg[act] == 0).sum()),
        "regime": regime_now(ic, results["bench"]["from"]), "fan": results["models"]["ranges"],
    })
    write("theories.json", {"defs": {t: {"name": d[0], "family": d[1], "rule": d[2], "source": d[3]} for t, d in THEORIES.items()}, "params": PARAMS, "results": badges,
                            "bench": results["bench"], "curves": results["curves"], "overfit": results["overfit"], "forward": results.get("forward"), "search": results.get("search")})
    write("models.json", results["models"])
    write("brokers.json", names)
    n_ret = m.px["tr"].ffill()[act].pct_change(fill_method=None).tail(500)
    write("returns.json", {"t": ymd(n_ret.index), "nepse": np.round(ic.pct_change().tail(500).to_numpy(), 4), "r": {s: n_ret[s].round(4).tolist() for s in act}})
    fee = _asof("commission", today.date())
    tax = _asof("gains_tax", today.date())
    quality = json.loads((paths.CLEAN / "quality.json").read_text())
    now = now or dt.datetime.now(ZoneInfo("Asia/Kathmandu"))
    write("meta.json", {
        "as_of": today, "generated": now.isoformat(timespec="minutes"), "forming": form,
        "closed": closed,
        "sources": {"prices": today, "brokers": flow_date, "fundamentals": F["period"].mode().iloc[0] if F["period"].notna().any() else None, "tests": results["tested"]},
        "missing": {"fundamentals": int(F["eps"].isna().sum()), "shares": len(act)},
        "quality": quality, "fees": {"slabs": fee["slabs"], "min": fee.get("minimum", 0), "sebon": rules()["fees"]["sebon_percent"], "dp": rules()["fees"]["dp_charge"],
                                     "tax_short": tax["short"], "tax_long": tax["long"], "side": side_cost(today.date())},
        "limit": _asof("price_limit", today.date())["percent"], "badge_rule": evaluate.config()})
    return {"shares": len(act), "signals": len(signals), "log": record}


def _months(sp, ic, n=24):
    p = pd.concat([ic.rename("NEPSE"), sp], axis=1).ffill()
    q = p.groupby(p.index.to_period("M")).last().pct_change(fill_method=None).tail(n)
    return {"m": [str(x) for x in q.index], "rows": {c: q[c].round(4).tolist() for c in q}}
