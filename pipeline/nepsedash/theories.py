"""Every trading theory on the dashboard: published rules, coded once, long only.

per_share() works on one share's own finished bars and returns, per theory, a state
array: True = the theory says "hold". cross_section() adds the theories that rank
shares against each other. Rules are the textbook ones; PARAMS translates them to each
timeframe (a 200-day average is about 40 weeks or 10 months). Nothing is tuned to NEPSE.

Causality: a value at bar i may only use bars 0..i. tests/test_causal.py recomputes
every theory on shortened histories and fails if any past value changes.
"""
import numpy as np
import pandas as pd
import talib
from numba import njit

from .engine import latch
from .vendor.flags_pennants import find_flags_pennants_trendline
from .vendor.head_shoulders import find_hs_patterns

PARAMS = {
    "D": dict(fast=50, mid=150, slow=200, year=230, slope=22, don_in=55, don_out=20, hold=20, obv=20, cmf=20, volavg=50, brk=20,
              profile=60, range=60, hs=6, flag=10, trend=60, swing=5, cloud=26, rsi2_exit=5, short=10),
    "W": dict(fast=10, mid=30, slow=40, year=52, slope=5, don_in=20, don_out=10, hold=8, obv=10, cmf=10, volavg=10, brk=10,
              profile=40, range=26, hs=4, flag=6, trend=26, swing=3, cloud=26, rsi2_exit=5, short=5),
    "M": dict(fast=3, mid=7, slow=10, year=12, slope=2, don_in=12, don_out=6, hold=4, obv=6, cmf=6, volavg=6, brk=6,
              profile=24, range=12, hs=3, flag=4, trend=12, swing=2, cloud=26, rsi2_exit=3, short=3),
}

# id: (name, family, one-sentence rule, source, needs a true opening price)
THEORIES = {
    "faber": ("Long-term average", "Trend", "Hold while the price is above its 200-day (40-week, 10-month) average.", "Faber 2007", False),
    "golden": ("Golden cross", "Trend", "Hold while the 50-day average is above the 200-day average.", "Classic moving-average crossover", False),
    "minervini": ("Trend template", "Trend", "Price above rising 50/150/200-day averages, near its yearly high, and stronger than 70% of shares.", "Minervini 2013", False),
    "weinstein": ("Stage 2", "Trend", "Breaks out above a rising 30-week average on heavier volume; leaves when it closes back below.", "Weinstein 1988", False),
    "turtle": ("Turtle breakout", "Trend", "Buys a 55-day high and sells a 20-day low.", "Donchian; Turtle system 2", False),
    "supertrend": ("Supertrend", "Trend", "Follows an average-true-range trailing line (10, 3).", "Seban", False),
    "ichimoku": ("Ichimoku cloud", "Trend", "Price above the cloud with the fast line above the slow line.", "Hosoda 1969", False),
    "adx": ("Directional movement", "Trend", "Buyers lead sellers (+DI above -DI) in a strong trend (ADX above 25).", "Wilder 1978", False),
    "macd": ("MACD", "Momentum", "MACD above its signal line and above zero.", "Appel 1979", False),
    "rsi2": ("RSI-2 pullback", "Reversal", "Buys a sharp 2-bar dip inside a long-term uptrend.", "Connors & Alvarez 2008", False),
    "rsi14": ("RSI oversold", "Reversal", "Buys when 14-bar RSI climbs back above 30; leaves at 70.", "Wilder 1978", False),
    "bollinger": ("Bollinger reversal", "Reversal", "Buys a close back inside the lower band; leaves at the middle band.", "Bollinger 2001", False),
    "squeeze": ("Volatility squeeze", "Momentum", "Bands tighten inside the Keltner channel, then price breaks upward.", "Carter 2005 (TTM squeeze)", False),
    "obv": ("On-balance volume", "Volume", "Volume flows into the share while its price is above average.", "Granville 1963", False),
    "cmf": ("Chaikin money flow", "Volume", "Closes near the highs on volume: money flow above +0.05.", "Chaikin", False),
    "volbreak": ("Volume breakout", "Volume", "New high on at least twice the normal volume.", "O'Neil 1988", False),
    "spring": ("Wyckoff spring", "Volume", "Dips below a trading range on volume, then closes back inside it.", "Wyckoff; Pruden 2007", False),
    "value_area": ("Volume profile", "Volume", "Price is accepted above the zone where 70% of volume traded.", "Steidlmayer; Dalton 1990", False),
    "candles": ("Candlestick reversal", "Pattern", "A bullish reversal candle (hammer, engulfing, morning star...) after a decline.", "Nison 1991, TA-Lib", True),
    "inv_hs": ("Inverse head & shoulders", "Pattern", "Three-bottom pattern completes with a close above the neckline.", "Edwards & Magee 1948", False),
    "flag": ("Bull flag", "Pattern", "A short pause after a sharp rise breaks upward.", "Edwards & Magee 1948", False),
    "trendline": ("Trendline breakout", "Pattern", "Closes above a falling or flat resistance line fitted to recent highs.", "Edwards & Magee 1948", False),
    "smc_structure": ("Market structure", "Smart money", "Closes above the last confirmed swing high; leaves below the last swing low.", "ICT / smart money concepts", False),
    "smc_block": ("Order block retest", "Smart money", "Returns to the last down candle before a structure break and holds it.", "ICT / smart money concepts", True),
    "momentum": ("12-month momentum", "Ranking", "The strongest fifth of shares over 12 months, skipping the last month.", "Jegadeesh & Titman 1993", False),
    "high52": ("Near yearly high", "Ranking", "The fifth of shares closest to their 52-week high.", "George & Hwang 2004", False),
    "sector": ("Leading sectors", "Ranking", "Shares in the three sectors that rose most in three months.", "Moskowitz & Grinblatt 1999", False),
    "lowvol": ("Low volatility", "Ranking", "The calmest fifth of shares.", "Ang et al. 2006; Blitz & van Vliet 2007", False),
    "reversal": ("One-month losers", "Ranking", "The fifth of shares that fell most in the last month.", "Jegadeesh 1990", False),
    "dividend": ("High dividend yield", "Ranking", "The fifth of shares with the highest cash dividend over the last year.", "Litzenberger & Ramaswamy 1979", False),
    "brokers": ("Broker accumulation", "Brokers", "The top five net-buying brokers absorb far more than the top five sellers release.", "Floorsheet concentration", False),
}
PER_SHARE = [k for k in THEORIES if THEORIES[k][1] not in ("Ranking", "Brokers")]
BULL_CANDLES = ["CDLHAMMER", "CDLENGULFING", "CDLPIERCING", "CDLMORNINGSTAR", "CDLMORNINGDOJISTAR", "CDL3WHITESOLDIERS",
                "CDL3INSIDE", "CDL3OUTSIDE", "CDLINVERTEDHAMMER", "CDLDRAGONFLYDOJI", "CDLBELTHOLD", "CDLKICKING"]


def _prev_max(x, n):
    return pd.Series(x).rolling(n).max().shift(1).to_numpy()


def _prev_min(x, n):
    return pd.Series(x).rolling(n).min().shift(1).to_numpy()


@njit(cache=True)
def supertrend(h, l, c, atr, mult):
    n = len(c)
    up, line = np.zeros(n, np.bool_), np.full(n, np.nan)
    ub, lb, d = np.nan, np.nan, True
    for i in range(n):
        if not np.isfinite(atr[i]):
            continue
        m = (h[i] + l[i]) / 2
        u, w = m + mult * atr[i], m - mult * atr[i]
        ub = u if not np.isfinite(ub) or u < ub or c[i - 1] > ub else ub
        lb = w if not np.isfinite(lb) or w > lb or c[i - 1] < lb else lb
        if d and c[i] < lb:
            d, ub = False, u
        elif not d and c[i] > ub:
            d, lb = True, w
        up[i], line[i] = d, lb if d else ub
    return up, line


@njit(cache=True)
def value_area(h, l, v, n, bins=24, share=0.70):
    """Rolling volume profile: (point of control, value-area high, value-area low). Bar volume is spread over its range."""
    T = len(h)
    poc, vah, val = np.full(T, np.nan), np.full(T, np.nan), np.full(T, np.nan)
    hist = np.zeros(bins)
    for i in range(n - 1, T):
        a, b = l[i - n + 1:i + 1].min(), h[i - n + 1:i + 1].max()
        if not b > a:
            continue
        w = (b - a) / bins
        hist[:] = 0
        for k in range(i - n + 1, i + 1):
            x, y = min(int((l[k] - a) / w), bins - 1), min(int((h[k] - a) / w), bins - 1)
            hist[x:y + 1] += v[k] / (y - x + 1)
        tot = hist.sum()
        if tot <= 0:
            continue
        p = int(hist.argmax())
        lo, hi, got = p, p, hist[p]
        while got < share * tot:
            up = hist[hi + 1] if hi + 1 < bins else -1.0
            dn = hist[lo - 1] if lo > 0 else -1.0
            if up >= dn:
                hi += 1
                got += up
            else:
                lo -= 1
                got += dn
        poc[i], vah[i], val[i] = a + (p + 0.5) * w, a + (hi + 1) * w, a + lo * w
    return poc, vah, val


@njit(cache=True)
def _fits(slope, pivot, y):
    """Squared distance to a line above all points through y[pivot]; -1 if a point pokes through."""
    b, err = y[pivot] - slope * pivot, 0.0
    for i in range(len(y)):
        d = slope * i + b - y[i]
        if d < -1e-5:
            return -1.0
        err += d * d
    return err


@njit(cache=True)
def resistance_line(y, fit):
    """Tightest line above y (vendored optimize_slope, compiled; tests check they agree).
    fit = the values whose best-fit line gives the starting slope. Returns slope, intercept."""
    n = len(y)
    x = np.arange(n)
    mx, my = x.mean(), fit.mean()
    s0 = ((x - mx) * (fit - my)).sum() / ((x - mx) ** 2).sum()
    pivot = int((y - (s0 * x + my - s0 * mx)).argmax())
    unit = (y.max() - y.min()) / n
    if unit <= 0:
        return 0.0, y[0]
    best, err, step, fresh, deriv = s0, _fits(s0, pivot, y), 1.0, True, 0.0
    while step > 0.0001:
        if fresh:
            e = _fits(best + unit * 0.0001, pivot, y)
            deriv = e - err
            if e < 0:
                e = _fits(best - unit * 0.0001, pivot, y)
                deriv = err - e
                if e < 0:
                    break
            fresh = False
        s = best - unit * step if deriv > 0 else best + unit * step
        e = _fits(s, pivot, y)
        if e < 0 or e >= err:
            step *= 0.5
        else:
            best, err, fresh = s, e, True
    return best, y[pivot] - best * pivot


@njit(cache=True)
def trendlines(h, l, c, n):
    """For every bar: lines fitted to the previous n bars, projected to this bar (log prices)."""
    T = len(c)
    res, sup, slope = np.full(T, np.nan), np.full(T, np.nan), np.full(T, np.nan)
    for i in range(n, T):
        a, b = resistance_line(h[i - n:i], c[i - n:i])
        res[i], slope[i] = a * n + b, a
        a, b = resistance_line(-l[i - n:i], -c[i - n:i])
        sup[i] = -(a * n + b)
    return res, sup, slope


@njit(cache=True)
def structure(o, h, l, c, k):
    """Market structure from confirmed swings (a swing at i-k is known at i).
    Returns up-state, last swing high, last swing low, order-block retest state."""
    n = len(c)
    up, sh, sl, retest = np.zeros(n, np.bool_), np.full(n, np.nan), np.full(n, np.nan), np.zeros(n, np.bool_)
    hi, lo, trend = np.nan, np.nan, 0
    b_lo, b_hi, waiting, inside = np.nan, np.nan, False, False
    for i in range(n):
        j = i - k
        if j >= k:
            if h[j] == h[j - k:i + 1].max():
                hi = h[j]
            if l[j] == l[j - k:i + 1].min():
                lo = l[j]
        if np.isfinite(hi) and c[i] > hi:
            trend = 1
            for m in range(i - 1, max(i - 20, -1), -1):      # last down candle before the break
                if c[m] < o[m]:
                    b_lo, b_hi, waiting = l[m], h[m], True
                    break
            hi = np.nan                                        # broken: wait for a new swing high
        elif np.isfinite(lo) and c[i] < lo:
            trend, lo, waiting, inside = -1, np.nan, False, False
        elif waiting and l[i] <= b_hi and c[i] > b_lo:
            waiting, inside = False, True
        if inside and c[i] < b_lo:
            inside = False
        up[i], sh[i], sl[i], retest[i] = trend == 1, hi, lo, inside
    return up, sh, sl, retest


def candle_signals(o, h, l, c):
    bull, bear = np.zeros(len(c), bool), np.zeros(len(c), bool)
    for name in BULL_CANDLES:
        x = getattr(talib, name)(o, h, l, c)
        bull |= x > 0
        bear |= x < 0
    for name in ("CDLSHOOTINGSTAR", "CDLHANGINGMAN", "CDLEVENINGSTAR", "CDLDARKCLOUDCOVER", "CDL3BLACKCROWS"):
        bear |= getattr(talib, name)(o, h, l, c) < 0
    return bull, bear


def indicators(b, tf):
    """The chart's indicators for one share. b: o h l c v t arrays in a DataFrame."""
    P = PARAMS[tf]
    o, h, l, c, v = (b[k].to_numpy(float) for k in "ohlcv")
    sma = lambda n: talib.SMA(c, n) if len(c) >= n else np.full(len(c), np.nan)  # noqa: E731
    up, mid, lo = talib.BBANDS(c, 20, 2, 2)
    macd, sig, hist = talib.MACD(c, 12, 26, 9)
    atr = talib.ATR(h, l, c, 14)
    st_up, st = supertrend(h, l, c, talib.ATR(h, l, c, 10), 3.0)
    poc, vah, val = value_area(h, l, v, P["profile"])
    return {"ma1": sma(P["fast"]), "ma2": sma(P["mid"]), "ma3": sma(P["slow"]), "ma20": sma(20), "bbu": up, "bbm": mid, "bbl": lo, "rsi": talib.RSI(c, 14),
            "macd": macd, "macds": sig, "macdh": hist, "atr": atr, "st": st, "st_up": st_up, "poc": poc, "vah": vah, "val": val}


def per_share(b, tf):
    """b: one share's finished bars (o h l c v t), DatetimeIndex. Returns (states, extras)."""
    P = PARAMS[tf]
    n = len(b)
    S = {k: np.zeros(n, bool) for k in PER_SHARE}
    X = {}
    if n < 30:
        return S, X
    o, h, l, c, v = (b[k].to_numpy(float) for k in "ohlcv")
    v = np.maximum(v, 1e-9)
    I = indicators(b, tf)
    ma1, ma2, ma3 = I["ma1"], I["ma2"], I["ma3"]
    lag = lambda x, k=1: np.r_[np.full(min(k, n), np.nan), x[:-k]] if k < n else np.full(n, np.nan)  # noqa: E731
    np.seterr(invalid="ignore", divide="ignore")
    volavg = talib.SMA(v, P["volavg"]) if n >= P["volavg"] else np.full(n, np.nan)

    S["faber"] = c > ma3
    S["golden"] = ma1 > ma3
    hi_y, lo_y = pd.Series(h).rolling(P["year"]).max().to_numpy(), pd.Series(l).rolling(P["year"]).min().to_numpy()
    X["near_high"] = c / hi_y
    S["minervini"] = (c > ma2) & (c > ma3) & (ma2 > ma3) & (ma3 > lag(ma3, P["slope"])) & (ma1 > ma2) & (c > ma1) \
        & (c >= 1.3 * lo_y) & (c >= 0.75 * hi_y)                       # the relative-strength rule is added in cross_section
    rising = ma2 > lag(ma2, P["slope"])
    S["weinstein"] = latch((c > ma2) & rising & (c > _prev_max(c, P["brk"])) & (v > 1.5 * lag(volavg)), c < ma2, 0)
    S["turtle"] = latch(c > _prev_max(h, P["don_in"]), c < _prev_min(l, P["don_out"]), 0)
    S["supertrend"] = I["st_up"].copy()

    mm = lambda k: (pd.Series(h).rolling(k).max() + pd.Series(l).rolling(k).min()).to_numpy() / 2  # noqa: E731
    ten, kij = mm(9), mm(26)
    s1, s2 = lag((ten + kij) / 2, P["cloud"]), lag(mm(52), P["cloud"])  # today's cloud was drawn 26 bars ago
    X["cloud_top"] = np.fmax(s1, s2)
    S["ichimoku"] = latch((c > np.maximum(s1, s2)) & (ten > kij), (c < kij) | (c < np.minimum(s1, s2)), 0)
    pdi, mdi, adx = talib.PLUS_DI(h, l, c, 14), talib.MINUS_DI(h, l, c, 14), talib.ADX(h, l, c, 14)
    X["adx"] = adx
    S["adx"] = latch((pdi > mdi) & (adx > 25), pdi < mdi, 0)
    S["macd"] = (I["macd"] > I["macds"]) & (I["macd"] > 0)

    rsi, r2 = I["rsi"], talib.RSI(c, 2)
    S["rsi2"] = latch((c > ma3) & (r2 < 10), c > talib.SMA(c, P["rsi2_exit"]), P["hold"])
    S["rsi14"] = latch((rsi > 30) & (lag(rsi) <= 30), rsi > 70, 2 * P["hold"])
    S["bollinger"] = latch((c > I["bbl"]) & (lag(c) <= lag(I["bbl"])), c > I["bbm"], P["hold"])
    ema20, atr20 = talib.EMA(c, 20), talib.ATR(h, l, c, 20)
    tight = (I["bbu"] < ema20 + 1.5 * atr20) & (I["bbl"] > ema20 - 1.5 * atr20)
    was_tight = pd.Series(tight).rolling(5).sum().shift(1).to_numpy() >= 5
    S["squeeze"] = latch(was_tight & ~tight & (c > I["bbm"]) & (c > lag(c)), c < I["bbm"], 0)
    X["tight"] = tight

    obv = talib.OBV(c, v)
    S["obv"] = (obv > talib.SMA(obv, P["obv"])) & (c > ma1)
    X["obv"] = obv
    rng = np.where(h > l, h - l, np.nan)
    mfv = np.nan_to_num(((c - l) - (h - c)) / rng) * v
    cmf = pd.Series(mfv).rolling(P["cmf"]).sum().to_numpy() / pd.Series(v).rolling(P["cmf"]).sum().to_numpy()
    X["cmf"] = cmf
    S["cmf"] = latch(cmf > 0.05, cmf < -0.05, 0)
    X["vol_ratio"] = v / lag(volavg)
    S["volbreak"] = latch((c > _prev_max(h, P["brk"])) & (v > 2 * lag(volavg)), c < pd.Series(c).rolling(P["brk"]).mean().to_numpy(), 0)

    floor, roof = _prev_min(l, P["range"]), _prev_max(h, P["range"])
    spring = (l < floor) & (c > floor) & (c > (h + l) / 2) & (v > lag(volavg)) & (roof / floor < 1.5)
    stop = pd.Series(np.where(spring, l, np.nan)).ffill().to_numpy()
    S["spring"] = latch(spring, (c < stop) | (c > roof), 3 * P["hold"])
    S["value_area"] = latch((c > I["vah"]) & (lag(c) <= lag(I["vah"])), c < I["poc"], 0)

    bull, bear = candle_signals(o, h, l, c)
    S["candles"] = latch(bull & (lag(c) < lag(talib.SMA(c, P["short"]))), bear & ~bull, P["hold"])
    X["candle_bull"], X["candle_bear"] = bull, bear

    lc = np.log(c)
    ihs, stop_hs = np.zeros(n, bool), np.full(n, np.nan)
    hs_tops, hs_bottoms = find_hs_patterns(lc, P["hs"])
    for p in hs_bottoms:
        ihs[p.break_i], stop_hs[p.break_i] = True, np.exp(p.r_shoulder_p)
    stop_hs = pd.Series(stop_hs).ffill().to_numpy()
    S["inv_hs"] = latch(ihs, c < stop_hs, 2 * P["hold"])
    X["patterns"] = [("ihs", p.start_i, p.head, p.break_i, float(np.exp(p.neck_end))) for p in hs_bottoms] \
        + [("hs", p.start_i, p.head, p.break_i, float(np.exp(p.neck_end))) for p in hs_tops]
    flags, fstop = np.zeros(n, bool), np.full(n, np.nan)
    try:
        bull_f, _, bull_p, _ = find_flags_pennants_trendline(lc, P["flag"])
    except Exception:  # noqa: BLE001 - the vendored optimiser gives up on flat series
        bull_f, bull_p = [], []
    for p in bull_f + bull_p:
        flags[p.conf_x], fstop[p.conf_x] = True, c[p.tip_x:p.conf_x + 1].min()
        X["patterns"].append(("flag", p.base_x, p.tip_x, p.conf_x, float(c[p.conf_x])))
    fstop = pd.Series(fstop).ffill().to_numpy()
    S["flag"] = latch(flags, c < fstop, P["hold"])
    res, sup, slope = trendlines(np.log(h), np.log(l), lc, P["trend"])
    S["trendline"] = latch((lc > res) & (lag(lc) <= lag(res)) & (slope <= 0), lc < sup, 0)
    X["res_line"], X["sup_line"] = np.exp(res), np.exp(sup)

    S["smc_structure"], X["swing_high"], X["swing_low"], S["smc_block"] = structure(o, h, l, c, P["swing"])
    # momentum inputs for the ranking theories
    roc = lambda a, z=0: lag(c, z) / lag(c, a) - 1 if z else c / lag(c, a) - 1  # noqa: E731
    y, m = P["year"], max(1, P["year"] // 12)
    X["mom"], X["r1m"], X["r3m"] = roc(y, m), roc(m), roc(3 * m)
    X["r6m"], X["r12m"] = roc(6 * m), roc(y)
    q = 3 * m
    X["rs"] = 0.4 * roc(q) + 0.2 * roc(2 * q) + 0.2 * roc(3 * q) + 0.2 * roc(4 * q)
    lr = np.r_[np.nan, np.diff(lc)]
    X["vol"] = pd.Series(lr).rolling(max(6, y // 2)).std().to_numpy()
    return S, X


def top_fifth(score, elig, hold_to=0.7, enter=0.8, every=1):
    """Hold the top fifth of eligible shares; keep a holding until it drops out of the top 30%."""
    r = score.where(elig).rank(axis=1, pct=True)
    e, x = r.to_numpy() >= enter, ~(r.to_numpy() >= hold_to)
    out = np.zeros(e.shape, bool)
    on = np.zeros(e.shape[1], bool)
    for i in range(len(e)):
        if i % every == 0:
            on = (on & ~x[i]) | e[i]
        out[i] = on
    return pd.DataFrame(out, index=score.index, columns=score.columns)


def cross_section(S, X, elig, sector, tf, yield12=None, broker=None):
    """S, X: dict name -> bars x shares DataFrame. Adds the ranking theories to S."""
    every = {"D": 5, "W": 1, "M": 1}[tf]           # daily rankings are refreshed weekly
    rs = X["rs"].where(elig).rank(axis=1, pct=True)
    X["rs_rank"] = rs
    S["minervini"] = S["minervini"] & (rs >= 0.7)
    S["momentum"] = top_fifth(X["mom"], elig, every=every)
    S["high52"] = top_fifth(X["near_high"], elig, every=every)
    S["lowvol"] = top_fifth(-X["vol"], elig, every=every)
    S["reversal"] = top_fifth(-X["r1m"], elig, every=every)
    names = [s for s in sorted(set(sector.values())) if s not in ("Others", "unknown")]
    by = pd.DataFrame({s: X["r3m"].where(elig)[[c for c in elig if sector[c] == s]].mean(axis=1) for s in names})
    lead = by.rank(axis=1, ascending=False) <= 3
    X["sector_lead"] = by
    S["sector"] = pd.DataFrame({c: lead[sector[c]] if sector[c] in lead else False for c in elig}, index=elig.index).astype(bool)
    if yield12 is not None:
        S["dividend"] = top_fifth(yield12.where(yield12 > 0), elig, every=every)
    if broker is not None:
        S["brokers"] = top_fifth(broker, elig & broker.notna(), every=every)
    return S, X
