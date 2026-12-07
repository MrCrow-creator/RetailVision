import argparse
import json
import logging

from ..openfoodfacts.config import Settings
from ..openfoodfacts.storage import read_json
from .config import EmbeddingSettings
from .pipeline import execute


def main():
    parser = argparse.ArgumentParser(
        description="Resume cached Gemini Embedding 2 jobs into Qdrant"
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--plan", "--dry-run", action="store_true", help="Inspect workload without writes/network"
    )
    mode.add_argument(
        "--validate",
        action="store_true",
        help="Verify cache and remote vectors without Gemini calls",
    )
    mode.add_argument("--inspect-report", action="store_true")
    parser.add_argument(
        "--limit", type=int, help="Maximum selected manifest jobs, not a product count"
    )
    parser.add_argument("--modality", choices=["all", "text", "image"], default="all")
    parser.add_argument(
        "--cache-only", action="store_true", help="Upload/recover cached vectors; no Gemini calls"
    )
    parser.add_argument("--retry-failed", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.WARNING)
    try:
        data_dir = Settings().data_dir
        if args.inspect_report:
            result = read_json(data_dir / "reports/embedding_generation.json")
        else:
            result = execute(
                EmbeddingSettings(),
                data_dir,
                plan=args.plan,
                validate_only=args.validate,
                limit=args.limit,
                modality=args.modality,
                cache_only=args.cache_only,
                retry_failed=args.retry_failed,
            )
        print(json.dumps(result, ensure_ascii=True, indent=2))
        return 0 if args.plan or args.inspect_report or result["status"] == "passed" else 2
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        print(
            json.dumps(
                {
                    "status": "failed",
                    "error_type": type(error).__name__,
                    "action": "Check configuration and data/reports/embedding_generation.json",
                }
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
