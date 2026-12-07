import json

from ..databases import postgres
from ..databases.qdrant import Qdrant
from ..embeddings.cache import Cache
from ..embeddings.cooldown import load_cooldown
from ..embeddings.pipeline import load_jobs
from ..openfoodfacts.pipeline import single_run
from ..openfoodfacts.storage import atomic_bytes, canonical, digest, fingerprint, now
from . import VALIDATION_VERSION
from .checks import run_checks
from .coverage import inspect_coverage


def checkpoint_hashes(data_dir):
    paths = [
        data_dir / "embeddings/product_embedding_manifest.jsonl",
        data_dir / "embeddings/embedding_cache.sqlite3",
        data_dir / "embeddings/embedding_cache.sqlite3-wal",
        data_dir / "embeddings/provider_cooldown.json",
        data_dir / "reports/embedding_generation.json",
    ]
    # An empty WAL/SHM can be created by SQLite read-lock bookkeeping; no job data changed.
    return {
        path: digest(path)
        for path in paths
        if path.is_file() and (not path.name.endswith("-wal") or path.stat().st_size > 0)
    }


def execute(settings, data_dir, *, sample_count=20, top_k=5, seed=42):
    if not 1 <= sample_count <= 100 or not 1 <= top_k <= 20:
        raise ValueError("Use 1-100 samples/mode and top-k 1-20")
    destination = data_dir / "reports/retrieval_validation.json"
    report = {
        "validation_version": VALIDATION_VERSION,
        "started_at": now(),
        "status": "running",
        "gemini_calls": 0,
        "database_mutations": 0,
        "configuration": {"samples_per_mode": sample_count, "top_k": top_k, "seed": seed},
        "evaluation_scope": (
            "Existing document/image vectors as queries over partially embedded products"
        ),
        "limitations": [
            "No new text or image query embeddings were generated.",
            "Self-search is a storage/ranking sanity check, not retrieval accuracy.",
            "Cross-modal same-product ranks are paired-source diagnostics, "
            "not shelf recognition accuracy.",
            "Category/brand overlap is descriptive evidence, not manually judged relevance.",
            "Identical/near-identical embeddings can tie; score validation is tie-aware.",
        ],
    }
    service = cache = None
    try:
        with single_run(data_dir):
            protected = checkpoint_hashes(data_dir)
            snapshot, jobs, _, manifest_hash = load_jobs(settings, data_dir)
            report.update(
                snapshot_id=snapshot.snapshot_id,
                manifest_sha256=manifest_hash,
                model=settings.gemini_embedding_model,
                dimension=settings.embedding_dimension,
                provider_cooldown=load_cooldown(data_dir, settings.gemini_embedding_model),
            )
            sql_result, rows = postgres.run(settings, snapshot, validate_only=True)
            report["postgresql"] = sql_result
            products = {p["product_id"]: p for p in rows["products"]}
            service = Qdrant(settings)
            report["vector_configuration"] = service.setup(validate_only=True)
            points = service.points()
            cache = Cache(data_dir / "embeddings/embedding_cache.sqlite3", read_only=True)
            coverage, statuses, ready = inspect_coverage(
                jobs, cache, points, snapshot.products, settings, snapshot.snapshot_id
            )
            cache.close()
            cache = None
            report["coverage"] = coverage
            status_bytes = "".join(canonical(row) + "\n" for row in statuses).encode("utf-8")
            atomic_bytes(data_dir / "reports/embedding_job_coverage.jsonl", status_bytes)
            if coverage["errors"]:
                raise ValueError("Embedding coverage has provenance or vector conflicts")
            recoverable = sum(
                values[state]
                for values in coverage["per_modality"].values()
                for state in ("cached_only", "remote_only", "unmarked")
            )
            report["recoverable_jobs"] = recoverable
            if recoverable:
                raise ValueError(
                    "Reconcile recoverable jobs with --cache-only before retrieval checks"
                )
            summaries, examples = run_checks(
                service,
                ready,
                products,
                snapshot.snapshot_id,
                sample_count=sample_count,
                top_k=top_k,
                seed=seed,
            )
            report.update(retrieval=summaries, examples=examples)
            # Re-read remote state to prove validation did not change any point/vector/marker.
            after_points = service.points()

            def remote_order(values):
                return sorted(values, key=lambda point: point["id"])

            if fingerprint(remote_order(points)) != fingerprint(remote_order(after_points)):
                raise ValueError("Qdrant changed during retrieval validation")
            if checkpoint_hashes(data_dir) != protected:
                raise ValueError("Embedding checkpoints changed during validation")
            snapshot.unchanged()
            report.update(
                status="passed",
                sources_unchanged=True,
                checkpoints_unchanged=True,
                qdrant_unchanged=True,
                completed_at=now(),
            )
    except Exception as error:
        report.update(status="failed", error_type=type(error).__name__)
        if type(error) is ValueError:
            report["reason"] = str(error)
        raise
    finally:
        if cache:
            cache.close()
        if service:
            service.client.close()
        atomic_bytes(
            destination, (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        )
    return report
