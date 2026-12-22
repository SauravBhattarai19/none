#!/usr/bin/env bash
# Daily research job for an always-on machine (an HPC login node through cron or
# scrontab, or any Linux box). Runs the slow studies that don't fit in GitHub
# Actions and pushes their results; the push rebuilds the site.
#
#   1. pull the repository (today's prices arrive through GitHub Actions)
#   2. skip the day if the prices haven't arrived yet (try again later)
#   3. scripts/elliott.py --full   Elliott wave evidence on every session and a
#                                  wider grid of degrees  -> data/research/elliott.json
#      scripts/robustness.py       the plan's backtest under many model seeds and
#                                  variants                -> data/research/robustness.json
#   4. commit data/research/ and push to main
#
# Setup: hpc/README.md. Settings (environment variables, all optional):
#   NEPSE_REPO_DIR   the clone to work in               (default: this script's repository)
#   NEPSE_PYTHON     python with requirements installed (default: python3)
#   NEPSE_WORKERS    processes to use                   (default: all cores)
#   NEPSE_SEEDS      model seeds for robustness.py      (default: 20)
#   NEPSE_FORCE=1    run even if today's prices are not in yet
set -euo pipefail

REPO_DIR="${NEPSE_REPO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
PY="${NEPSE_PYTHON:-python3}"
WORKERS="${NEPSE_WORKERS:-$(nproc 2>/dev/null || echo 4)}"
SEEDS="${NEPSE_SEEDS:-20}"
cd "$REPO_DIR"
log() { echo "$(date -u +%FT%TZ) $*"; }

git fetch -q origin main
git checkout -q main
git merge -q --ff-only origin/main

# Today's prices in? (Nepal date; the newest date in the NEPSE index file)
today_npt="$(TZ=Asia/Kathmandu date +%F)"
newest="$(tail -n 1 data/nepse-index.csv | cut -d, -f1)"
if [ "$newest" != "$today_npt" ] && [ "${NEPSE_FORCE:-0}" != "1" ]; then
  # Weekends and holidays end here every time: that's fine.
  log "newest prices are from $newest (today is $today_npt): nothing to do"
  exit 0
fi
marker="data/research/.last-run"
if [ -f "$marker" ] && [ "$(cat "$marker")" = "$newest" ] && [ "${NEPSE_FORCE:-0}" != "1" ]; then
  log "already ran for $newest"
  exit 0
fi

log "elliott.py --full ($WORKERS workers)"
"$PY" scripts/elliott.py --full --workers "$WORKERS"
log "robustness.py ($SEEDS seeds, $WORKERS workers)"
"$PY" scripts/robustness.py --seeds "$SEEDS" --workers "$WORKERS"
echo "$newest" > "$marker"

git add data/research
if git diff --cached --quiet; then
  log "no change"
  exit 0
fi
git commit -q -m "Update research for $newest (daily job)"
for attempt in 1 2 3 4; do
  if git push -q origin HEAD:main; then
    log "pushed research for $newest"
    exit 0
  fi
  sleep $((attempt * 20))
  git pull -q --rebase origin main   # the price update may have pushed meanwhile
done
log "push failed"
exit 1
