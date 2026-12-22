#!/bin/bash
# What cron starts:  run.sh daily | weekly [options]
# Works in its own clone (NEPSE_STORE/repo, branch main), never in anyone's working folder.
set -u
export NEPSE_STORE="${NEPSE_STORE:-$HOME/nepse-store}"
JOB="${1:?daily or weekly}"; shift
[ -f "$NEPSE_STORE/env" ] && . "$NEPSE_STORE/env"        # PATH to node, written by setup.sh
export OMP_NUM_THREADS=8 OPENBLAS_NUM_THREADS=8 NEPSE_WORKERS="${NEPSE_WORKERS:-24}" MPLBACKEND=Agg
LOG="$NEPSE_STORE/logs/$JOB-$(TZ=Asia/Kathmandu date +%Y-%m).log"
mkdir -p "$NEPSE_STORE/logs"

# Outside 15:25-18:50 in Nepal the daily job has nothing to do; leave before touching anything.
if [ "$JOB" = daily ] && [ $# -eq 0 ]; then
  T=$(TZ=Asia/Kathmandu date +%H%M)
  { [ "$T" -lt 1525 ] || [ "$T" -gt 1850 ]; } && exit 0
fi
cd "$NEPSE_STORE/repo" || { echo "no clone at $NEPSE_STORE/repo: run ops/setup.sh" >&2; exit 1; }
{
  # one job at a time also for the git pull: skip it while another run is working
  flock -n "$NEPSE_STORE/run.lock" git pull -q --rebase origin main || echo "$(date) pull skipped or failed: using the code already here"
  cd pipeline || exit 1
  nice -n 10 "$NEPSE_STORE/venv/bin/python" -W ignore -m "nepsedash.$JOB" "$@"
} >> "$LOG" 2>&1
