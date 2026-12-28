from __future__ import annotations

import os
import sys
import tempfile
import asyncio
from pathlib import Path


BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

_temp_dir = tempfile.TemporaryDirectory(prefix="zhivault-tests-")
os.environ["ZHIVAULT_DB_PATH"] = str(Path(_temp_dir.name) / "test.db")
os.environ["ZHIVAULT_TESTING"] = "1"
os.environ.pop("ZHIVAULT_API_TOKEN", None)


def pytest_sessionfinish(session, exitstatus):
    try:
        from app.database import engine

        asyncio.run(engine.dispose())
    except Exception:
        pass
    try:
        _temp_dir.cleanup()
    except OSError:
        pass
