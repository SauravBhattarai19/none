# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

NEPSE Desk: a static, visual dashboard of the Nepal Stock Exchange for the owner's own trading and investing, rebuilt after every session by a job on one Linux machine and hosted on GitHub Pages (https://sauravbhattarai19.github.io/none/, repo `SauravBhattarai19/none`). README.md covers setup, schedule and recovery; keep it to one page. The version before this rewrite is tag `v1-plan`; its files sit unused in `old/`.

## Commands

```bash
P=~/nepse-store/venv/bin/python
cd pipeline && $P -m pytest -q tests/test_engine.py tests/test_causal.py   # ~10 s
$P -m pytest -q tests/test_site.py          # the gate before publishing; needs web/public/data and web/dist
$P -m nepsedash.verify NABIL GVL            # shown prices and indicators vs Merolagani, formulas redone by hand
$P -m nepsedash.daily --now --no-push       # whole daily run without publishing (~4 min)
$P -m nepsedash.weekly --only [--fast]      # tests and models only, writes results/weekly.json (--fast skips tuning)
cd web && npm run dev                       # the site on whatever is in web/public/data; npm run build type-checks too
```

## How it fits together

Raw data, results and logs live **outside git** in `~/nepse-store` (env `NEPSE_STORE`; paths in `pipeline/nepsedash/paths.py`): `raw/day` (one parquet per session, the whole market incl. delisted shares), `raw/floorsheet` (every trade with brokers, from 2025), `raw/index`, `raw/fundamentals`, `raw/actions`, `clean/`, `results/weekly.json`, `state.json`, `logs/`. cron runs `ops/run.sh` in a **separate clone** `~/nepse-store/repo` on `main`, which pulls first, so a fix goes live by pushing to `main`. `daily.announce` refuses to publish from any other branch.

`pipeline/nepsedash/`
- `sources/` ShareSansar (tables, indices, reports, dividends) and floorsheets. `backfill*.py` fill gaps; everything skips what it already has.
- `clean.py` validates (pandera), classifies securities, adjusts for bonus, rights and cash → `clean/daily.parquet`. Columns `o h l c` are price-adjusted, `tr` is total return, `eff` the true daily change.
- `bars.py` daily/weekly/monthly bars, `is_closed`; unfinished bars are drawn but never used for a decision.
- `theories.py` 31 textbook rules, one place, `PARAMS` per timeframe. `vendor/` holds MIT-licensed pattern code (neurotrader888).
- `panel.py` the market as sessions × shares plus every theory's state. `engine.py` the numba backtest: equal money in every share a theory picks (cash when fewer than 10), decide at the close, buy at the next session's average price, dated costs, limits, settlement (`rules.py`, `config/market_rules.toml`).
- `evaluate.py` badges by `config/badges.toml`. `ranker.py`, `search.py`, `allocate.py`, `marketmodels.py` are models, each judged against simple baselines.
- `publish.py` writes the JSON in `web/public/data`. `weekly.py` heavy, `daily.py` light.

`web/src/`: `data.ts` types and loaders, `core.ts` state/format/tooltips, `charts.ts` all chart code, `shared.ts` share cards, `pages/*.ts`. Hash routes `#/market`, `#/stock/NABIL`. Holdings are only in `localStorage` (`nd-book`).

Publishing: the built site is a single commit force-pushed to branch `site`; then `data/live/status.json` and `signals.csv` (append-only, never rewrite) go to `main`, which triggers `.github/workflows/publish-dashboard.yml` (deploy; on a failed update its `alarm` job fails on purpose so GitHub emails the owner, and it keeps a `data-alarm` issue if Issues are enabled, which they weren't in Dec 2026). `schedule-updater.yml` and `src/` are the old scraper, kept as a backup that updates `data/company-wise`.

## Rules that matter

- **`config/badges.toml` was fixed before any result was seen.** Never change it, `PARAMS` or a theory to make something pass. Zero Proven theories is a valid result; the Signals page says so.
- **No look-ahead.** Any new theory must pass `tests/test_causal.py`, which recomputes it on shortened histories.
- **Survivorship:** tests use every share that traded at the time, not today's list. Don't filter by today's symbols before a backtest.
- Before 2018-02-19 opening prices are not real (`OPEN_OK`); rules that need them are off before then.
- A model that doesn't beat its baseline over the whole period and in both halves stays out of signals, and the site says it failed.
- Missing data is shown as missing. Don't fill it in.
- Raw data never goes into git; neither do holdings.

## Gotchas

- A day is final when the table's turnover sum equals NEPSE's own total (true on 677 of 680 sessions); `daily.fetch` relies on it.
- ShareSansar's history endpoints need POST + CSRF token; page `length` must stay ≤ 50. `/ajaxtodayshareprice` with a past `date` gives the whole market of that day.
- Symbols can contain `/` or spaces (government bonds); only ordinary shares get company downloads.
- Commission, tax, price limits and trading weekdays change: add a new dated entry to `market_rules.toml`, don't edit old ones.
- Ubuntu cron ignores `CRON_TZ`; `run.sh` checks Kathmandu time itself.
- GitHub's own `schedule` runs hours late, which is why it is only used for the freshness check.
- Lightweight Charts: `localization.priceFormatter` beats a series' own format; charts must be created after their card is on the page (`queueMicrotask` in `shared.mainChart`).
- ECharts features are imported one by one in `charts.ts`; a missing import (e.g. `LabelLayout`) fails silently.
- The machine is shared: stay under about 48 threads (`NEPSE_WORKERS`), leave the GPU alone.
