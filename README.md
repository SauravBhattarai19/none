# NEPSE Desk

A visual dashboard of the Nepal Stock Exchange that updates itself after every trading day.

**Live:** https://sauravbhattarai19.github.io/none/

| Page | What it answers |
|---|---|
| Market | Is the market strong or weak, which sectors lead, what moved |
| Trader | One share: candles, indicators, support and resistance, patterns, broker flow |
| Investor | One share: fair value, profitability, balance sheet, dividends, peers |
| Stock | Everything about one share on one screen |
| Screener | Ready-made trader and investor screens, plus your own filters |
| Portfolio | Your holdings, risk, position size, watchlist. Kept only in your browser, never uploaded |
| Signals | Today's signals and the tested record of every theory |

Every reading works on daily, weekly and monthly bars. A theory gives signals only if it earned **Proven**: after all costs it beat NEPSE and the average liquid share, over the whole test and in both halves, and survived a check for lucky finds. The rules are in `pipeline/config/badges.toml` and were fixed before any result was seen.

## Schedule

One Linux machine does the work; GitHub only hosts the result. The jobs read the clock in Nepal, so US clock changes don't matter.

| When (Nepal time) | What |
|---|---|
| Mon–Fri 15:30 to 18:30, every 15 min | Wait until the day's prices are final, validate, analyse, build, test, publish. Later tries add the broker trades when they appear. On a holiday nothing changes |
| Saturday, about 14:00 | Test every theory and model again and refresh the badges (about 15 minutes) |
| 19:00 and 22:00 on GitHub | Compare the dashboard with ShareSansar, to notice a machine that is off |

If a check fails, nothing new is published: the last good dashboard stays, its header says so, and the `publish-dashboard` run on GitHub fails on purpose, which GitHub emails to you (Settings → Notifications → Actions). If you switch on Issues for this repository, an issue labelled `data-alarm` also stays open until the next good update.

## Setup on a new machine

Needs Linux, Python 3.12, Node 20+, an SSH key that can push to this repository, and about 3 GB of disk.

```bash
git clone git@github.com:SauravBhattarai19/none.git && cd none
ops/setup.sh                      # Python and web packages, and a separate clone in ~/nepse-store/repo
cd ~/nepse-store/repo/pipeline
P=~/nepse-store/venv/bin/python
$P -m nepsedash.backfill_more indices       # first time only: history since 2011
$P -m nepsedash.backfill days               # about 2 hours; safe to stop and restart
$P -m nepsedash.backfill_more floorsheet
$P -m nepsedash.backfill_more companies     # about 1 hour
$P -m nepsedash.backfill_more sectors
~/nepse-store/repo/ops/run.sh weekly        # test everything and publish
~/nepse-store/repo/ops/setup.sh --cron      # start the schedule
```

In the repository settings, Pages → Source must be **GitHub Actions**. No passwords or tokens are stored anywhere.

## Recovery

| Problem | Do this |
|---|---|
| See what happened | `tail -50 ~/nepse-store/logs/daily-*.log` |
| Update now, or catch up after days offline | `~/nepse-store/repo/ops/run.sh daily --now` (missed days are filled in) |
| Try everything without publishing | `ops/run.sh daily --now --no-push` |
| ShareSansar changed its page | Fix `pipeline/nepsedash/sources/sharesansar.py`, push to `main`; the next run uses it |
| A bad price got in | Delete that day's file in `~/nepse-store/raw/day/`, then update now |
| Test the alarm | `ops/run.sh daily --now --rehearse-failure`, then update now to clear it |
| Lost the machine | Setup above. Only the downloads take time; nothing else is unique to it except saved past company reports in `raw/fundamentals` |
| Go back to the previous site | Remove the two `nepse-store` lines with `crontab -e`, then make `main` equal to tag `v1-plan`; its own workflow publishes it |

## Where things are

`pipeline/` data, tests, theories and publishing · `web/` the site (Vite, TypeScript, Lightweight Charts, ECharts) · `ops/` setup and runner · `data/live/` status and the append-only record of signals · `data/company-wise/` older price files, still updated by GitHub as a backup · `old/` the previous version · branch `site` the published files, replaced each day.

Sources: ShareSansar (prices, indices, reports, dividends), [nepse-floorsheet-archive](https://github.com/jagdishsah126/nepse-floorsheet-archive) and Merolagani (broker trades). Fees, taxes and trading rules, with dates and sources, are in `pipeline/config/market_rules.toml`.

**Known gaps:** past company reports are only saved from December 2026 on, so growth is empty until late 2027 and fundamentals can't be tested yet. Hydropower capacity and purchase rates have no reliable source. The floorsheet shows brokers, not the investors behind them, and starts in 2025. This is a personal research tool, not investment advice.
