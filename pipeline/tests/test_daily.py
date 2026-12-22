"""The gate that keeps bad data off the site: each kind of damage must be named, good data must pass."""
import json

import pandas as pd
import pytest

from nepsedash import daily, paths

pytestmark = pytest.mark.skipif(not (paths.CLEAN / "daily.parquet").exists(), reason="no data store here")


@pytest.fixture
def store(tmp_path, monkeypatch):
    d = pd.read_parquet(paths.CLEAN / "daily.parquet")
    d = d[d["date"] >= d["date"].max() - pd.Timedelta(days=60)]
    q = json.loads((paths.CLEAN / "quality.json").read_text())
    monkeypatch.setattr(paths, "CLEAN", tmp_path)
    date = str(d["date"].max().date())

    def check(change=lambda x: x, before=q, now=q, date=date):
        change(d.copy()).to_parquet(tmp_path / "daily.parquet")
        return " / ".join(daily.problems(date, before, now))
    check.date, check.q = date, q
    return check


def last(d):
    return (d["date"] == d["date"].max()) & (d["kind"] == "equity")


def test_good_data_passes(store):
    assert store() == ""


def test_each_kind_of_damage_is_caught(store):
    def wrong_prices(d):
        k = d[last(d)].nlargest(20, "t").index
        d.loc[k, ["c", "h"]] *= 1.4
        d.loc[k, "eff"] = 0.4
        return d
    assert "daily limit" in store(wrong_prices)
    assert "only" in store(lambda d: d[~last(d) | (d["symbol"] < "D")])
    assert "newest day" in store(lambda d: d[d["date"] < d["date"].max()])
    assert "valid closing price" in store(lambda d: d.assign(c=d["c"].where(d["symbol"] != "NABIL")))
    assert "disagree with the older files" in store(now=store.q | {"close_differs": 500})


def test_a_good_run_clears_a_failure_even_with_nothing_new(monkeypatch, tmp_path):
    """Published today, then a failed run: the next tick must publish again so the site stops saying it failed."""
    import datetime as dt
    import types
    now = dt.datetime(2026, 12, 22, 16, 0, tzinfo=daily.NPT)
    monkeypatch.setattr(daily, "dt", types.SimpleNamespace(datetime=types.SimpleNamespace(now=lambda tz: now), date=dt.date, time=dt.time))
    s, said = {"published": "2026-12-22", "brokers": "2026-12-22", "failed": None}, []
    monkeypatch.setattr(daily, "state", lambda: s)
    monkeypatch.setattr(daily, "save", lambda **k: s.update(k))
    monkeypatch.setattr(daily, "fetch", lambda *x: "2026-12-22")
    monkeypatch.setattr(daily, "fetch_brokers", lambda *x, **k: True)
    monkeypatch.setattr(daily, "analyse", lambda d: {"log": []})
    monkeypatch.setattr(daily, "build_site", lambda: None)
    monkeypatch.setattr(daily, "announce", lambda st, *x, **k: said.append(st["ok"]))
    monkeypatch.setattr(paths, "RESULTS", tmp_path)
    (tmp_path / "weekly.json").write_text('{"tested": "2026-12-20"}')
    tick = types.SimpleNamespace(now=False, no_push=False, rehearse_failure=False)
    daily.run(tick)
    assert said == []                                # complete: nothing to do
    s["failed"] = ["2026-12-22", "something broke"]
    daily.run(tick)
    assert said == [True] and s["failed"] is None
    daily.run(tick)
    assert said == [True]
