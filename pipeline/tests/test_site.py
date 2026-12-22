"""Last gate before publishing: the files are complete and right, and every page opens without an error."""
import functools
import http.server
import json
import threading

import pandas as pd
import pytest

from nepsedash import paths

DATA, DIST = paths.SITE_DATA, paths.REPO / "web" / "dist"
PAGES = ["market", "trader", "investor", "stock/{}", "screener", "portfolio", "signals"]
pytestmark = pytest.mark.skipif(not (DATA / "meta.json").exists(), reason="no dashboard built here")


def read(name):
    return json.loads((DATA / name).read_text(), parse_constant=lambda c: pytest.fail(f"{name} holds {c}"))


def test_files_are_complete():
    meta, st = read("meta.json"), read("stocks.json")
    newest = pd.read_parquet(paths.CLEAN / "daily.parquet", columns=["date"])["date"].max()
    assert meta["as_of"] == str(newest.date())
    assert len(st["rows"]) > 200
    for r in st["rows"]:
        assert (DATA / "s" / f"{r['s']}.json").exists(), r["s"]
    for n in ("market", "theories", "signals", "models", "returns", "brokers"):
        read(f"{n}.json")
    size = [f.stat().st_size for f in DATA.rglob("*.json")]
    assert max(size) < 3e6 and sum(size) < 120e6
    assert (DIST / "data" / "meta.json").read_text() == (DATA / "meta.json").read_text(), "the built site holds older data"


def test_prices_match_the_source_table():
    st = read("stocks.json")
    day = pd.read_parquet(paths.DAY / f"{read('meta.json')['as_of']}.parquet").set_index("symbol")["close"]
    n = 0
    for r in st["rows"]:
        if r["traded"]:
            assert abs(r["p"] / day[r["s"]] - 1) < 1e-4, r["s"]
            n += 1
    assert n > 150
    for r in st["rows"][::12]:
        s = read(f"s/{r['s']}.json")
        for tf in "DWM":
            b = s["tf"][tf]
            assert len({len(b[k]) for k in ("t", "o", "h", "l", "c", "v")}) == 1 and b["t"] == sorted(set(b["t"]))
            assert abs(b["c"][-1] / r["p"] - 1) < 1e-3, (r["s"], tf)
            assert all(x is None or 0 <= x <= 100 for x in b["rsi"])
            assert all(lo <= min(o, c) + 1e-6 and hi >= max(o, c) - 1e-6 for o, h, lo, c, hi in zip(b["o"], b["h"], b["l"], b["c"], b["h"], strict=True))


def test_signals_come_only_from_proven_theories():
    th, sg = read("theories.json"), read("signals.json")
    for r in sg["rows"]:
        assert th["results"][f"{r['theory']}|{r['tf']}"]["badge"] == "proven"


@pytest.fixture(scope="module")
def server():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(DIST)))
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_address[1]}"
    s.shutdown()


@pytest.mark.parametrize("size", [(1440, 900), (390, 844)])
def test_every_page_opens(server, size):
    from playwright.sync_api import sync_playwright
    meta, st = read("meta.json"), read("stocks.json")
    y, mo, d = meta["as_of"].split("-")
    stamp = f"{int(d)} {'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()[int(mo) - 1]} {y}"
    busiest = max(st["rows"], key=lambda r: r["t20"] or 0)["s"]
    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_context(viewport={"width": size[0], "height": size[1]}).new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)[:300]))
        page.on("console", lambda m: errors.append(m.text[:300]) if m.type == "error" and "status.json" not in (m.location or {}).get("url", "") else None)
        for path in PAGES:
            page.goto(f"{server}/#/{path.format(busiest)}")
            page.reload()
            page.wait_for_selector("#main .card canvas, #main .card table, #main .card form", timeout=20000)
            page.wait_for_timeout(400)
            assert not errors, (path, errors)
            assert stamp in page.inner_text(".asof"), path
            box = page.locator(".asof").bounding_box()
            assert box["x"] >= 0 and box["x"] + box["width"] <= page.viewport_size["width"], f"{path}: the date is off the screen"
            assert page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0, f"{path} is wider than the screen"
            assert page.locator("#main [role=alert]").count() == 0, path
        b.close()
