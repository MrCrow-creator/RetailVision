import argparse
import json
import logging

from ..databases.config import DatabaseSettings
from ..openfoodfacts.config import Settings
from .runner import execute


def main():
    parser = argparse.ArgumentParser(
        description="Validate cached-vector retrieval without Gemini calls"
    )
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)
    try:
        result = execute(
            DatabaseSettings(),
            Settings().data_dir,
            sample_count=args.samples,
            top_k=args.top_k,
            seed=args.seed,
        )
        print(
            json.dumps({key: value for key, value in result.items() if key != "examples"}, indent=2)
        )
        return 0
    except Exception as error:
        print(
            json.dumps(
                {
                    "status": "failed",
                    "error_type": type(error).__name__,
                    "action": "See data/reports/retrieval_validation.json",
                }
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
