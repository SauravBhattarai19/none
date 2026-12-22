"""No theory may change its mind about the past when new bars arrive."""
import numpy as np
import pandas as pd
import pytest

from nepsedash import paths, theories


def share(n=700, seed=3):
    g = np.random.default_rng(seed)
    r = g.normal(0.0004, 0.02, n) + 0.01 * np.sin(np.arange(n) / 25)
    c = 100 * np.exp(r.cumsum())
    o = np.r_[c[0], c[:-1]] * (1 + g.normal(0, 0.004, n))
    h, lo = np.maximum(o, c) * (1 + abs(g.normal(0, 0.008, n))), np.minimum(o, c) * (1 - abs(g.normal(0, 0.008, n)))
    v = g.lognormal(9, 0.7, n)
    return pd.DataFrame({"o": o, "h": h, "l": lo, "c": c, "v": v, "t": v * c}, index=pd.bdate_range("2015-01-01", periods=n))


@pytest.mark.parametrize("tf", ["D", "W", "M"])
@pytest.mark.parametrize("seed", [3, 4])
def test_past_states_never_change(tf, seed):
    b = share(seed=seed)
    full, X = theories.per_share(b, tf)
    for cut in (260, 333, 418, 501, 640):
        part, Y = theories.per_share(b.iloc[:cut], tf)
        for k in theories.PER_SHARE:
            np.testing.assert_array_equal(part[k], full[k][:cut], err_msg=f"{k} {tf} looks ahead (cut {cut})")
        for k in Y:
            if k != "patterns":
                np.testing.assert_allclose(np.asarray(Y[k], float), np.asarray(X[k], float)[:cut], rtol=1e-7, atol=1e-7, err_msg=f"{k} {tf}")


def test_every_theory_fires():
    fired = dict.fromkeys(theories.PER_SHARE, 0)
    for seed in range(12):
        for k, s in theories.per_share(share(seed=seed), "D")[0].items():
            fired[k] += int(s.any())
    assert all(fired.values()), {k: v for k, v in fired.items() if not v}


def test_compiled_trendline_matches_vendored():
    from nepsedash.vendor.trendline_automation import fit_trendlines_high_low
    b = np.log(share()[["h", "l", "c"]].to_numpy())
    for i in range(60, 700, 53):
        h, lo, c = b[i - 60:i].T
        sup, res = fit_trendlines_high_low(h, lo, c)
        np.testing.assert_allclose(theories.resistance_line(h, c), res, rtol=1e-6)
        a, k = theories.resistance_line(-lo, -c)
        np.testing.assert_allclose((-a, -k), sup, rtol=1e-6)


def test_no_sector_that_was_only_known_later():
    """ShareSansar files delisted companies under "Merged". Used as a sector it would tell a test the future."""
    from nepsedash import clean
    assert clean.from_name("Laxmi Bank Limited ( LBL )") == "Commercial Banks"
    assert clean.from_name("Samriddhi Finance Company Limited (former World Merchant Banking) ( SFCL )") == "Finance"
    assert clean.from_name("Nagbeli Laghubitta Bikash Bank Limited") == "Microfinance"
    assert clean.from_name("Surya Life Insurance Company Limited") == "Life Insurance"
    assert clean.from_name("Everest Insurance Company Limited") == "Non-Life Insurance"
    if paths.ACTIONS.exists():
        got = clean.classify(sorted(clean.site_sectors()))
        assert not {"Merged", "Non Category", "Unclassified"} & {sector for _, sector in got.values()}
