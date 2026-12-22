"""Where things live. Raw data and models stay outside git, in NEPSE_STORE."""
import os
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
STORE = Path(os.environ.get("NEPSE_STORE", Path.home() / "nepse-store"))
RAW = STORE / "raw"
DAY = RAW / "day"                # one parquet per trading day: the whole market table
FLOOR = RAW / "floorsheet"       # one parquet per trading day: every trade with brokers
INDEX = RAW / "index"            # one parquet per index
FUND = RAW / "fundamentals"      # one json per company per reported quarter
ACTIONS = RAW / "actions"        # dividends, rights
CLEAN = STORE / "clean"          # validated, adjusted panels
RESULTS = STORE / "results"      # backtests, models
LOGS = STORE / "logs"
SITE_DATA = REPO / "web" / "public" / "data"
CONFIG = REPO / "pipeline" / "config"


def ensure():
    for p in (DAY, FLOOR, INDEX, FUND, ACTIONS, CLEAN, RESULTS, LOGS):
        p.mkdir(parents=True, exist_ok=True)
