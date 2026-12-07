import argparse
import json
import logging

from ..openfoodfacts.config import Settings
from .config import DatabaseSettings
from .local import start_local
from .pipeline import execute


def main():
    parser = argparse.ArgumentParser(
        description="Load/validate the prepared RetailVision database snapshot"
    )
    parser.add_argument("--stage", choices=["all", "postgresql", "neo4j", "qdrant"], default="all")
    parser.add_argument("--validate", action="store_true")
    parser.add_argument(
        "--up",
        action="store_true",
        help="Start local Docker databases with generated local credentials",
    )
    parser.add_argument(
        "--postgres-port", type=int, help="Local Docker host-port override, used only with --up"
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)
    try:
        if args.up:
            start_local(args.postgres_port)
            return 0
        result = execute(DatabaseSettings(), Settings().data_dir, args.validate, args.stage)
        print(json.dumps(result, ensure_ascii=True, indent=2))
        return 0
    except Exception as error:
        print(
            json.dumps(
                {
                    "status": "failed",
                    "error_type": type(error).__name__,
                    "reason": str(error)
                    if type(error) is ValueError
                    else "Driver/configuration error",
                    "action": "See data/reports/database_loading.json or database_validation.json",
                }
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
