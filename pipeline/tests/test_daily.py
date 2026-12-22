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
