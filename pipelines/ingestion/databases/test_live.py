"""Cross-platform npm entry point for explicitly requested live integration tests."""

import os
import subprocess
import sys

from ..openfoodfacts.config import ROOT


def main():
    return subprocess.call(
        [
            sys.executable,
            "-m",
            "pytest",
            "-c",
            "pipelines/pyproject.toml",
            "pipelines/tests/test_database_live.py",
        ],
        cwd=ROOT,
        env={**os.environ, "RUN_DATABASE_TESTS": "1"},
    )


if __name__ == "__main__":
    raise SystemExit(main())
