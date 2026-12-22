"""The engine's arithmetic, checked against vectorbt and by hand."""
import numpy as np
import pandas as pd
import pytest

from nepsedash.engine import simulate


def market(T=400, N=6, seed=1):
    r = np.random.default_rng(seed).normal(0.0005, 0.02, (T, N))
    close = 100 * np.exp(r.cumsum(0))
    px = close * (1 + np.random.default_rng(seed + 1).normal(0, 0.003, (T, N)))
    return px, close


def run(state, px, close, cost=0.0, tax=0.0, settle=0, slots=0, lock_up=None, last=None):
    T, N = px.shape
    no = np.zeros((T, N), bool)
    return simulate(state, np.ones((T, N), bool), px, close, no if lock_up is None else lock_up, no,
                    np.full(N, T) if last is None else last, np.full(T, cost), np.full(T, tax), np.full(T, tax),
                    np.arange(T), settle, slots)


def test_matches_vectorbt():
    vbt = pytest.importorskip("vectorbt")
    px, close = market()
    c = pd.DataFrame(close)
    state = (c > c.rolling(20).mean()).to_numpy()
    s = pd.DataFrame(state).shift(1, fill_value=False)
    pf = vbt.Portfolio.from_signals(c, s, ~s, price=pd.DataFrame(px), fees=0.004, init_cash=1.0, size=np.inf, freq="1D")
    ours = run(state, px, close, cost=0.004)[2]
    ours = ours[np.lexsort((ours[:, 1], ours[:, 0]))]
    ref = pf.trades.records.sort_values(["col", "entry_idx"])
    assert len(ours) == len(ref)
    assert (ours[:, 1] == ref["entry_idx"]).all() and (ours[:, 2] == ref["exit_idx"]).all()
    gross = ref["exit_price"] / ref["entry_price"] - 1
    np.testing.assert_allclose(ours[:, 3], gross, atol=1e-9)
    # vectorbt charges the entry fee on top, we take it out of the unit: (1+g)(1-f)^2 vs (1+g)(1-f)/(1+f)
    net = (1 + gross) * (1 - 0.004) / (1 + 0.004) - 1
    done = ours[:, 5] == 0
    np.testing.assert_allclose(ours[done, 4], net[done], atol=1e-4)


def test_trades_next_session_and_costs():
    px = np.array([[10.0], [11], [12], [13], [14]])
    st = np.array([[True], [True], [False], [False], [False]])
    tr = run(st, px, px, cost=0.01, tax=0.05)[2]
    assert tr[0, 1] == 1 and tr[0, 2] == 3                      # decided on 0 and 2, traded on 1 and 3
    got = 0.99 / 11 * 13 * 0.99
    assert tr[0, 4] == pytest.approx(got - 0.05 * (got - 1) - 1)


def test_settlement_and_limit_lock():
    px = np.linspace(10, 20, 11)[:, None]
    st = np.zeros((11, 1), bool)
    st[0] = True
    assert run(st, px, px, settle=2)[2][0, 2] == 4               # bought on 1, sellable from 4
    lock = np.zeros((11, 1), bool)
    lock[1:3] = True
    st[:] = True
    assert run(st, px, px, lock_up=lock)[2][0, 1] == 3           # waits until the lock opens


def test_portfolio_return_adds_up():
    px, close = market()
    ret, inv, tr = run(np.ones(px.shape, bool), px, close)
    total = np.prod(1 + ret) - 1
    assert total == pytest.approx((close[-1] / px[1]).mean() - 1, rel=1e-9)
