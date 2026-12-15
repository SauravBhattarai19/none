# Running the NEPSE Plan's jobs on your own machine (HPC or any Linux box)

GitHub Actions does the daily work: it scrapes prices, rebuilds the plan and deploys
the site. Two things work better from a machine you control:

1. **On-time updates.** GitHub starts scheduled workflows late or skips them. In
   December 2026 the 15:15 NPT price update started 8 to 17 hours late. A cron job
   on your machine can start the workflow itself at 15:20, 16:05 and 17:35 NPT.
   `dispatch_update.sh` does this. The site is then rebuilt by about 15:30 NPT.
2. **Heavy research.** `daily.sh` runs the slow studies and pushes their results,
   and the push rebuilds the site:
   - `scripts/elliott.py --full` tests the Elliott wave counts on every session
     since 2014 (CI tests every 5th session), over a wider grid of wave sizes.
   - `scripts/robustness.py` re-runs the whole walk-forward backtest with 20 model
     seeds and 6 variants. This shows how much of the track record is luck of
     one model fit.

Both jobs are safe to run more often than needed.

## 1. A GitHub token (once)

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token:

- Repository access: **only `SauravBhattarai19/none`**
- Permissions:
  - **Actions: Read and write**, to start the update workflow.
  - **Contents: Read and write**, only if `daily.sh` will push research results.
    Skip it if you use an SSH key for pushing.
- Expiry: up to a year. Set a reminder to renew it.

Store it on the machine, never in the repository:

```bash
mkdir -p ~/.config/nepse-plan && chmod 700 ~/.config/nepse-plan
```

```bash
printf '%s' 'github_pat_XXXX' > ~/.config/nepse-plan/token && chmod 600 ~/.config/nepse-plan/token
```

Test it. It should print `started schedule-updater.yml ...`, and a run appears
under the repository's Actions tab:

```bash
hpc/dispatch_update.sh
```

## 2. A clone with Python (for `daily.sh`)

```bash
git clone https://github.com/SauravBhattarai19/none.git ~/nepse-plan
```

```bash
cd ~/nepse-plan && python3 -m venv .venv && .venv/bin/pip install -r scripts/requirements.txt
```

For pushing, either add an SSH deploy key with write access (repository Settings →
Deploy keys) and use the `git@github.com:` URL, or let git use the token from step 1:

```bash
git -C ~/nepse-plan config credential.helper '!f() { echo username=x-access-token; echo "password=$(cat ~/.config/nepse-plan/token)"; }; f'
```

Commits need a name and an email. Use GitHub's no-reply address if you don't want
your own email in the history:

```bash
git -C ~/nepse-plan config user.name "nepse-plan job" && git -C ~/nepse-plan config user.email "<id>+<user>@users.noreply.github.com"
```

Try one run, even if today's prices aren't in yet:

```bash
NEPSE_FORCE=1 NEPSE_PYTHON=~/nepse-plan/.venv/bin/python ~/nepse-plan/hpc/daily.sh
```

## 3. Cron

`crontab -e` on a machine that is always on. Times are Nepal time (UTC+5:45). If
your cron doesn't support `CRON_TZ`, use the UTC times in the comments. NEPSE
trades Monday to Friday. Sunday is included in case the old Sunday–Thursday week
returns; extra runs do no harm.

```cron
CRON_TZ=Asia/Kathmandu
# start the price update after the 15:00 close, then twice more in case ShareSansar is late
20 15 * * 0-5  $HOME/nepse-plan/hpc/dispatch_update.sh >> $HOME/nepse-plan-dispatch.log 2>&1   # 09:35 UTC
5  16 * * 0-5  $HOME/nepse-plan/hpc/dispatch_update.sh >> $HOME/nepse-plan-dispatch.log 2>&1   # 10:20 UTC
35 17 * * 0-5  $HOME/nepse-plan/hpc/dispatch_update.sh >> $HOME/nepse-plan-dispatch.log 2>&1   # 11:50 UTC
# heavy research once today's prices are in (it exits early otherwise; retried at 21:40)
40 18 * * 0-5  NEPSE_PYTHON=$HOME/nepse-plan/.venv/bin/python $HOME/nepse-plan/hpc/daily.sh >> $HOME/nepse-plan-daily.log 2>&1   # 12:55 UTC
40 21 * * 0-5  NEPSE_PYTHON=$HOME/nepse-plan/.venv/bin/python $HOME/nepse-plan/hpc/daily.sh >> $HOME/nepse-plan-daily.log 2>&1   # 15:55 UTC
```

**Slurm clusters** often don't allow cron on login nodes. Use `scrontab -e`. It
takes the same lines, each with `#SCRON` options above it, for example:

```
#SCRON -p <partition> -t 02:00:00 -c 16 --mem=16G
40 18 * * 0-5 NEPSE_WORKERS=16 NEPSE_PYTHON=$HOME/nepse-plan/.venv/bin/python $HOME/nepse-plan/hpc/daily.sh
```

Without `CRON_TZ` support in scrontab, write the times in the cluster's own time zone.

The dispatch lines need no compute, so they can stay in a plain crontab anywhere,
even a Raspberry Pi. **No machine at all?** A free web cron service such as
cron-job.org can send the same request: POST to
`https://api.github.com/repos/SauravBhattarai19/none/actions/workflows/schedule-updater.yml/dispatches`
with headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`
and body `{"ref":"main"}`. Give that service a token with only "Actions: Read and
write".

## What runs where

| Job | Where | When | Output |
|---|---|---|---|
| Price scraper (`src/dailyDataScrapper.py`) | GitHub Actions | dispatched from your cron at 15:20 / 16:05 / 17:35 NPT; GitHub's own schedule as a fallback | `data/company-wise/*.csv` |
| Plan, site and today's Elliott counts (`scripts/build_site.py`) | GitHub Actions | after every scraper run, and after every push of `data/research/` | GitHub Pages |
| Elliott evidence (`scripts/elliott.py --full`) | your machine | 18:40 NPT | `data/research/elliott.json` |
| Plan robustness (`scripts/robustness.py`) | your machine | 18:40 NPT | `data/research/robustness.json` |

The site works without your machine. It then uses the last research files that were
pushed, and the scheduled GitHub runs, however late.
