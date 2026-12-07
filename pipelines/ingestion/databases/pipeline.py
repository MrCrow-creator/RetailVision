import json

from ..openfoodfacts.storage import atomic_bytes, now
from . import DATABASE_VERSION, neo4j, postgres, qdrant
from .embeddings import prepare
from .source import load_snapshot


def execute(settings, data_dir, validate_only=False, stage="all"):
    snapshot = load_snapshot(data_dir)
    report = {
        "requested_stage": stage,
        "validation_only": validate_only,
        "pipeline_version": DATABASE_VERSION,
        "started_at": now(),
        "snapshot_id": snapshot.snapshot_id,
        "status": "in_progress",
        "source_checksums": {
            str(path.relative_to(data_dir)): checksum for path, checksum in snapshot.files.items()
        },
        "services": {},
        "embedding_generation": "not_run",
    }
    destination = (
        data_dir
        / "reports"
        / ("database_validation.json" if validate_only else "database_loading.json")
    )
    current = "postgresql"
    try:
        # Verify SQL first even for graph/Qdrant-only actions, establishing the join backbone.
        sql_result, sql_data = postgres.run(
            settings, snapshot, validate_only or stage not in {"all", "postgresql"}
        )
        report["services"]["postgresql"] = sql_result
        if stage in {"all", "neo4j"}:
            current = "neo4j"
            report["services"]["neo4j"] = neo4j.run(settings, snapshot, sql_data, validate_only)
        if stage in {"all", "qdrant"}:
            current = "qdrant"
            manifest, workload = prepare(snapshot, settings, data_dir)
            report["services"]["qdrant"] = qdrant.run(settings, snapshot, validate_only)
            report["embedding_preparation"] = workload
            manifest_path = data_dir / "embeddings/product_embedding_manifest.jsonl"
            if validate_only:
                if manifest_path.read_bytes() != manifest:
                    raise ValueError(
                        "Embedding preparation manifest differs from current input/model"
                    )
            else:
                atomic_bytes(manifest_path, manifest)
        snapshot.unchanged()
        report.update(status="passed", completed_at=now())
    except Exception as error:
        # Exception text from drivers may include credentials/connection URLs; never serialize it.
        report.update(status="failed", failed_stage=current, error_type=type(error).__name__)
        if type(error) is ValueError:
            report["reason"] = str(error)
        report["driver_code"] = getattr(error, "sqlstate", None) or getattr(error, "code", None)
        atomic_bytes(destination, (json.dumps(report, indent=2) + "\n").encode())
        raise
    atomic_bytes(destination, (json.dumps(report, indent=2) + "\n").encode())
    return report
