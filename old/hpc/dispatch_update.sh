#!/usr/bin/env bash
# Start the daily price update on GitHub now (workflow "update-companies-data").
#
# GitHub's own schedule for that workflow runs hours late (8-17 h in Dec 2026),
# so a cron job on any always-on machine calls this a few times after the
# 15:00 NPT close. The scraper is idempotent: extra runs only rewrite the same
# rows. The site rebuild follows automatically (update-breadth-chart-and-site).
#
# Needs a fine-grained GitHub token limited to this repository with
# "Actions: Read and write". Keep it OUT of the repository:
#   mkdir -p ~/.config/nepse-plan && chmod 700 ~/.config/nepse-plan
#   printf '%s' 'github_pat_...' > ~/.config/nepse-plan/token && chmod 600 ~/.config/nepse-plan/token
# or export NEPSE_GH_TOKEN in the cron environment.
#
# Usage: hpc/dispatch_update.sh [workflow-file]   (default schedule-updater.yml)
set -euo pipefail

REPO="${NEPSE_REPO:-SauravBhattarai19/none}"
WORKFLOW="${1:-schedule-updater.yml}"
TOKEN_FILE="${NEPSE_TOKEN_FILE:-$HOME/.config/nepse-plan/token}"
TOKEN="${NEPSE_GH_TOKEN:-}"
if [ -z "$TOKEN" ]; then
  [ -r "$TOKEN_FILE" ] || { echo "no token: set NEPSE_GH_TOKEN or create $TOKEN_FILE" >&2; exit 2; }
  TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
fi

body="$(mktemp)"
trap 'rm -f "$body"' EXIT
code="$(curl -sS -o "$body" -w '%{http_code}' --retry 3 --retry-delay 20 -X POST \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/dispatches" \
  -d '{"ref":"main"}')"

if [ "$code" = "204" ]; then
  echo "$(date -u +%FT%TZ) started $WORKFLOW on $REPO"
else
  echo "$(date -u +%FT%TZ) could not start $WORKFLOW: HTTP $code $(head -c 300 "$body")" >&2
  exit 1
fi
