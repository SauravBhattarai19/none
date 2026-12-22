"""The daily update. cron starts it every 15 minutes; it reads the clock in Nepal and decides.

    python -m nepsedash.daily               what cron runs (15:30 to 18:45 Nepal time, Monday to Friday)
    python -m nepsedash.daily --now         run at once, whatever the time (recovery, backfill)
    python -m nepsedash.daily --no-push     everything except publishing
    python -m nepsedash.daily --rehearse-failure   pretend validation failed, to test the alarm

Order: fetch, validate, store, analyse, build, test, publish. Nothing reaches the live site
unless every step before it passed; on a failure the last good dashboard stays, marked as late,
and data/live/status.json makes GitHub raise the alarm. Every step can be repeated safely.
"""
import argparse
import datetime as dt
import fcntl
import json
import os
import shutil
import subprocess
import sys
import time
import traceback
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from . import backfill, backfill_more, paths
from .rules import _asof, rules
from .sources import floorsheet
from .sources.sharesansar import ShareSansar, SourceError

NPT = ZoneInfo("Asia/Kathmandu")
START, END = dt.time(15, 30), dt.time(18, 45)      # the last tick is 18:30
LAST_TICK = dt.time(18, 25)
STATE = paths.STORE / "state.json"
WEB = paths.REPO / "web"


class NotYet(Exception):
    """Nothing wrong: the day's data isn't final. The next tick tries again."""


class Bad(Exception):
    """The data or the build failed a check. Nothing is published."""


class GitError(OSError):
    """Usually the network: worth another try at the next tick."""


def log(*a):
    print(f"{dt.datetime.now(NPT):%Y-%m-%d %H:%M:%S}", *a, flush=True)


def state():
    return json.loads(STATE.read_text()) if STATE.exists() else {}


def save(**kw):
    s = state() | kw
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(s, indent=1, default=str))
    tmp.replace(STATE)


# ---------------------------------------------------------------- fetch
def index_turnover(date):
    i = pd.read_parquet(paths.INDEX / "12.parquet")
    r = i[i["date"].astype(str).str[:10] == date]
    return float(r["turnover"].iloc[0]) if len(r) else None


def missed(ss, before):
    """Sessions this machine slept through."""
    for d in backfill.trading_days("2011-01-01")[-120:]:
        if d < before and not (paths.DAY / f"{d}.parquet").exists():
            backfill.write_parquet(ss.day(d), paths.DAY / f"{d}.parquet")
            log("backfilled prices of", d)


def fetch(last_chance, by_hand=False):
    """Bring the raw store up to the newest finished session. Returns its date."""
    ss = ShareSansar(delay=1.5)
    date, table = ss.latest_day()
    f = paths.DAY / f"{date}.parquet"
    backfill_more.indices(until=date)
    ours, official = float(table["turnover"].sum()), index_turnover(date)
    seen = state().get("seen", {})
    save(seen={"date": date, "turnover": ours})
    # NEPSE's own turnover equals the sum of the table once the day is final (677 of 680 past days)
    exact = official and abs(ours / official - 1) < 0.001
    settled = seen.get("date") == date and seen.get("turnover") == ours and ours >= (official or 0) * 0.999
    if not (exact or settled):
        msg = f"{date}: share table Rs {ours:,.0f}, NEPSE total {f'Rs {official:,.0f}' if official else 'missing'}"
        if last_chance:
            raise Bad(f"prices still not final at the last try ({msg})")
        if by_hand:
            missed(ss, date)
            date = max(f.stem for f in paths.DAY.glob("*.parquet") if f.stem < date)
            log("not final yet:", msg, "- using the last finished session,", date)
            return date
        raise NotYet(msg)
    look = ["symbol", "open", "high", "low", "close", "volume", "turnover"]
    key = lambda t: t[look].sort_values("symbol").reset_index(drop=True).round(4).astype({c: float for c in look[1:]})  # noqa: E731
    if not f.exists() or not key(pd.read_parquet(f)).equals(key(table)):       # new, or corrected by the source
        backfill.write_parquet(table, f)
        log("stored prices of", date, f"{len(table)} securities")
    missed(ss, date)
    return date


def fetch_brokers(date, slow_source):
    """Broker trades arrive later than prices; the dashboard doesn't wait for them."""
    for d in [x for x in backfill.trading_days(backfill_more.FLOOR_FROM)[-30:] if x <= date]:
        f = paths.FLOOR / f"{d}.parquet"
        if f.exists():
            continue
        try:
            t = floorsheet.from_archive(d)
            if t is None and slow_source and d == date:
                t = floorsheet.from_merolagani(d)
        except Exception as e:  # noqa: BLE001 - a missing floorsheet is shown on the page, not fatal
            log("floorsheet", d, type(e).__name__, e)
            continue
        if t is None:
            continue
        total = index_turnover(d)
        if total and float(t["amount"].sum()) < 0.99 * total:
            log("floorsheet", d, "incomplete, not stored")
            continue
        backfill.write_parquet(t, f)
        log("stored", len(t), "broker trades of", d)
    return (paths.FLOOR / f"{date}.parquet").exists()


# ---------------------------------------------------------------- validate
def problems(date, before, now):
    """Reasons not to publish. Empty list = good."""
    out = []
    d = pd.read_parquet(paths.CLEAN / "daily.parquet", columns=["symbol", "date", "h", "l", "c", "eff", "kind", "v"])
    e = d[d["kind"] == "equity"]
    days = np.sort(e["date"].unique())
    if str(days[-1])[:10] != date:
        out.append(f"newest day in the store is {str(days[-1])[:10]}, expected {date}")
    n = e[e["date"].isin(days[-21:])].groupby("date").size()
    if n.iloc[-1] < 0.6 * n.iloc[:-1].median():
        out.append(f"only {n.iloc[-1]} shares have a price, normally about {n.iloc[:-1].median():.0f}")
    t = e[e["date"] == days[-1]].set_index("symbol")
    lim = _asof("price_limit", pd.Timestamp(days[-1]).date())["percent"] / 100
    first = e.groupby("symbol")["date"].min()
    wild = t[(t["eff"].abs() > lim + 0.012) & (first.reindex(t.index) < days[-10])]
    if len(wild) > 3:
        out.append(f"{len(wild)} shares moved more than the {lim:.0%} daily limit: {', '.join(wild.index[:6])}")
    if (t["c"] <= 0).any() or t["c"].isna().any():
        out.append("a share has no valid closing price")
    i = pd.read_parquet(paths.INDEX / "12.parquet").sort_values("date")
    i = i[i["date"].astype(str).str[:10] <= date]["close"].tail(2).to_numpy()
    if abs(i[1] / i[0] - 1) > 0.09:
        out.append(f"NEPSE index moved {i[1] / i[0] - 1:+.1%} in a day, beyond its 8% halt")
    if before and now["close_differs"] > before.get("close_differs", 0) + 5:
        out.append(f"{now['close_differs']} closing prices now disagree with the older files (was {before['close_differs']})")
    f = paths.FLOOR / f"{date}.parquet"
    if f.exists():
        fl = pd.read_parquet(f, columns=["symbol", "qty"]).groupby("symbol")["qty"].sum()
        raw = pd.read_parquet(paths.DAY / f"{date}.parquet").set_index("symbol")["volume"]
        x = pd.concat([fl, raw], axis=1, keys=["a", "b"]).dropna()
        off = (x["a"] / x["b"] - 1).abs() > 0.02
        if off.mean() > 0.05:
            out.append(f"broker trades and prices disagree on volume for {off.mean():.0%} of shares")
    return out


# ---------------------------------------------------------------- analyse and build
def analyse(date):
    from . import brokers, clean, marketmodels, panel, publish
    qf = paths.CLEAN / "quality.json"
    before = json.loads(qf.read_text()) if qf.exists() else None
    now = clean.build(until=date)
    bad = problems(date, before, now)
    if bad:
        if before:
            qf.write_text(json.dumps(before))      # keep comparing with the last good run
        raise Bad("; ".join(bad))
    brokers.aggregate()
    log("validated and stored,", now["rows"], "rows")
    res = json.loads((paths.RESULTS / "weekly.json").read_text())
    m = panel.compute(panel.load())
    v = marketmodels.volatility(m.index["close"].ffill(), pd.Timestamp(res["bench"]["from"]))
    res["models"]["ranges"], res["models"]["volatility"] = marketmodels.ranges(v), {"model": v["model"], "qlike": v["qlike"], "today": v["next"]}
    info = publish.publish(m, publish.clean(res, 5))
    log("dashboard data written:", info["shares"], "shares,", info["signals"], "signals")
    return info


def build_site():
    r = subprocess.run(["npm", "run", "build"], cwd=WEB, capture_output=True, text=True, timeout=300)
    if r.returncode:
        raise Bad("site build failed: " + (r.stdout + r.stderr)[-600:])
    t = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "tests/test_site.py"], cwd=paths.REPO / "pipeline", capture_output=True, text=True, timeout=400)
    if t.returncode:
        raise Bad("site test failed: " + t.stdout[-900:])
    log("site built and tested:", t.stdout.strip().splitlines()[-1])


# ---------------------------------------------------------------- publish
def git(*a, cwd, check=True, **kw):
    r = subprocess.run(["git", *a], cwd=cwd, capture_output=True, text=True, timeout=600, **kw)
    if check and r.returncode:
        raise GitError(f"git {a[0]} failed: {r.stderr.strip()[-400:]}")
    return r.stdout.strip()


def push_site(status, dist=None):
    """The built site is one commit on its own branch, replaced each time, so the repository doesn't grow."""
    d = paths.STORE / "site"
    url = git("remote", "get-url", "--push", "origin", cwd=paths.REPO)
    if not (d / ".git").exists():
        d.mkdir(parents=True, exist_ok=True)
        git("init", "-q", "-b", "site", cwd=d)
        git("remote", "add", "origin", url, cwd=d)
    git("remote", "set-url", "origin", url, cwd=d)
    if dist:
        for x in d.iterdir():
            if x.name != ".git":
                shutil.rmtree(x) if x.is_dir() else x.unlink()
        shutil.copytree(dist, d, dirs_exist_ok=True)
    if not (d / "index.html").exists():
        return False                                   # nothing good has been published yet
    (d / "data" / "status.json").write_text(json.dumps(status))
    git("add", "-A", cwd=d)
    tree = git("write-tree", cwd=d)
    c = git("commit-tree", tree, "-m", f"Dashboard {status['as_of']}", cwd=d)
    git("reset", "-q", "--soft", c, cwd=d)
    git("push", "-q", "-f", "origin", f"{c}:refs/heads/site", cwd=d)
    git("reflog", "expire", "--expire=now", "--all", cwd=d)
    git("gc", "-q", "--prune=now", cwd=d, check=False)
    return True


def push_main(status, signals):
    """The small public record: status, and signals written down on the day they appeared (never rewritten)."""
    live = paths.REPO / "data" / "live"
    live.mkdir(parents=True, exist_ok=True)
    (live / "status.json").write_text(json.dumps(status, indent=1) + "\n")
    f, key = live / "signals.csv", ["date", "timeframe", "theory", "symbol"]
    old = pd.read_csv(f, dtype=str) if f.exists() else pd.DataFrame(columns=[*key, "badge", "price"])
    new = pd.DataFrame(signals, columns=old.columns).astype(str)
    new = new[~new[key].agg("|".join, axis=1).isin(set(old[key].agg("|".join, axis=1)))]
    if len(new) or not f.exists():
        pd.concat([old, new]).to_csv(f, index=False)
    git("add", "data/live", cwd=paths.REPO)
    if subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=paths.REPO).returncode == 0:
        return
    git("commit", "-q", "-m", f"Dashboard {status['as_of']}: {'updated' if status['ok'] else 'update failed'}", cwd=paths.REPO)
    for k in range(4):
        try:
            git("push", "-q", "origin", "HEAD:main", cwd=paths.REPO)
            return
        except GitError:
            if k == 3:
                raise
            time.sleep(5 * (k + 1))
            git("pull", "-q", "--rebase", "origin", "main", cwd=paths.REPO)


def announce(status, dist=None, signals=(), push=True):
    log("OK" if status["ok"] else "FAILED", status["message"])
    if not push:
        return
    here = git("branch", "--show-current", cwd=paths.REPO)
    if here != "main":
        raise Bad(f"publishing only works from a clone on branch main, this one is on '{here}'")
    push_site(status, dist)
    push_main(status, list(signals))
    log("pushed")


# ---------------------------------------------------------------- one run
def run(a):
    now = dt.datetime.now(NPT)
    s = state()
    if not (a.now or (now.weekday() < 5 and START <= now.time() <= END)):
        return
    last = now.time() >= LAST_TICK and not a.now
    today = str(now.date())
    if not a.now and s.get("published") == today and s.get("brokers") == today and not s.get("failed"):
        return                                          # today is complete
    try:
        if a.rehearse_failure:
            raise Bad("rehearsal: this is a test of the failure alarm")
        date = fetch(last, a.now)
        have = fetch_brokers(date, slow_source=a.now or now.time() >= dt.time(17, 25))
        done = s.get("published") == date and (s.get("brokers") == date or not have) and not s.get("failed")   # a failure stays until a good run clears it
        if done and not a.now:
            if date < today:
                raise NotYet(f"newest session is {date}: market closed today, or today's prices are not out yet")
            return
        info = analyse(date)
        build_site()
        tested = json.loads((paths.RESULTS / "weekly.json").read_text())["tested"]
        late = (now.date() - dt.date.fromisoformat(tested)).days
        st = {"ok": True, "as_of": date, "at": now.isoformat(timespec="minutes"),
              "message": "Updated" + ("" if have else "; today's broker trades are not out yet") + (f"; strategy tests are {late} days old" if late > 15 else "")}
        announce(st, WEB / "dist", info["log"], not a.no_push)
        if not a.no_push:
            save(published=date, brokers=date if have else s.get("brokers"), failed=None)
    except NotYet as e:
        log("not yet:", e)
        if last:
            log("no session today (holiday), or the prices never came; the freshness check on GitHub looks again tonight")
        return
    except Exception as e:  # noqa: BLE001 - every failure must reach the status file
        traceback.print_exc()
        temporary = isinstance(e, (SourceError, OSError)) and not last and not a.now
        if temporary:
            log("will try again in 15 minutes")
            return
        msg = str(e)[:500] if isinstance(e, (Bad, SourceError)) else f"{type(e).__name__}: {e}"[:500]
        if s.get("failed") != [today, msg] or a.now:    # say it once, not every 15 minutes
            announce({"ok": False, "as_of": s.get("published") or "never", "at": now.isoformat(timespec="minutes"), "message": msg}, push=not a.no_push)
            if not a.no_push:
                save(failed=[today, msg])
        sys.exit(1)


def refresh_companies(n=40):
    """After publishing: re-read the company pages we checked longest ago, so reports and dividends stay current."""
    have = sorted(paths.ACTIONS.glob("*.json"), key=lambda f: f.stat().st_mtime)
    seen = pd.read_parquet(sorted(paths.DAY.glob("*.parquet"))[-1], columns=["symbol"])["symbol"]
    old = [f.stem for f in have if f.stem in set(seen) and time.time() - f.stat().st_mtime > 5 * 86400][:n]
    fresh = [s for s in backfill_more.ordinary_shares() if s in set(seen) and not (paths.ACTIONS / f"{s}.json").exists()]
    backfill_more.companies((fresh + old)[:n], again=True)


def main():
    ap = argparse.ArgumentParser()
    for f in ("--now", "--no-push", "--rehearse-failure"):
        ap.add_argument(f, action="store_true")
    a = ap.parse_args()
    paths.ensure()
    os.environ.setdefault("OMP_NUM_THREADS", "8")
    with open(paths.STORE / "run.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("another run is still working")
            return
        before = state().get("published")
        run(a)
        if state().get("published") != before:
            refresh_companies()


if __name__ == "__main__":
    main()
