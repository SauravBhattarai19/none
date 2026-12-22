#!/bin/bash
# Sets up (or repairs) the machine that runs the updates. Safe to run again.
#   ops/setup.sh          environment, clone, website packages
#   ops/setup.sh --cron   the same, then adds the two cron lines and keeps every other line
set -eu
export NEPSE_STORE="${NEPSE_STORE:-$HOME/nepse-store}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
URL="${NEPSE_REMOTE:-git@github.com:SauravBhattarai19/none.git}"
mkdir -p "$NEPSE_STORE/logs"
command -v node >/dev/null || { echo "install Node 20 or newer first"; exit 1; }
[ -x "$NEPSE_STORE/venv/bin/python" ] || python3.12 -m venv "$NEPSE_STORE/venv"
"$NEPSE_STORE/venv/bin/pip" install -q -r "$HERE/pipeline/requirements.txt"
"$NEPSE_STORE/venv/bin/python" -m playwright install chromium-headless-shell
[ -d "$NEPSE_STORE/repo/.git" ] || git clone -q --branch main --depth 50 "$URL" "$NEPSE_STORE/repo"
(cd "$NEPSE_STORE/repo" && git remote set-url origin "$URL" && git pull -q --rebase origin main)
(cd "$NEPSE_STORE/repo/web" && npm ci --no-audit --no-fund)
echo "export PATH=\"$(dirname "$(command -v node)"):\$PATH\"" > "$NEPSE_STORE/env"
if [ "${1:-}" = --cron ]; then
  # Ubuntu's cron ignores CRON_TZ, so the daily line covers both US clock settings
  # (15:30 in Nepal is 03:45 in winter and 04:45 in summer in Chicago) and run.sh checks Nepal time.
  { crontab -l 2>/dev/null | grep -v "nepse-store/repo/ops/run.sh" || true
    echo "*/15 3-8 * * 1-5 /bin/bash $NEPSE_STORE/repo/ops/run.sh daily"
    echo "10 2 * * 6 /bin/bash $NEPSE_STORE/repo/ops/run.sh weekly"
  } | crontab -
  crontab -l
fi
