import json
from collections import Counter

from ..databases.embeddings import prepare
from ..databases.source import load_snapshot
from ..openfoodfacts.pipeline import single_run
from ..openfoodfacts.storage import atomic_bytes, digest, now
from . import WORKER_VERSION
from .cache import Cache
from .models import batches, contract
from .provider import Gemini
from .sink import VectorSink
from .worker import process


def load_jobs(settings, data_dir):
    snapshot = load_snapshot(data_dir)
    expected, preparation = prepare(snapshot, settings, data_dir)
    path = data_dir / "embeddings/product_embedding_manifest.jsonl"
    if path.read_bytes() != expected:
        raise ValueError(
            "Embedding manifest differs from verified source/configuration; rerun db:load"
        )
    jobs = [json.loads(line) for line in expected.splitlines()]
    keys = set()
    for job in jobs:
        contract(job)
        if job["cache_key"] in keys:
            raise ValueError("Duplicate embedding job")
        keys.add(job["cache_key"])
    return snapshot, jobs, preparation, digest(path)


def execute(
    settings,
    data_dir,
    *,
    plan=False,
    validate_only=False,
    limit=None,
    modality="all",
    cache_only=False,
    retry_failed=False,
):
    if limit is not None and limit < 1:
        raise ValueError("Job limit must be positive")
    snapshot, jobs, preparation, manifest_hash = load_jobs(settings, data_dir)
    selected = [job for job in jobs if modality == "all" or job["modality"] == modality]
    if limit is not None:
        selected = selected[:limit]
    cache_path = data_dir / "embeddings/embedding_cache.sqlite3"
    report = {
        "worker_version": WORKER_VERSION,
        "started_at": now(),
        "snapshot_id": snapshot.snapshot_id,
        "manifest_sha256": manifest_hash,
        "model": settings.gemini_embedding_model,
        "dimension": settings.embedding_dimension,
        "total_manifest_jobs": len(jobs),
        "selected_jobs": len(selected),
        "scope": {"modality": modality, "limit": limit},
        "job_counts": dict(Counter(job["modality"] for job in selected)),
        "gemini_key_configured": bool(settings.gemini_api_key.get_secret_value().strip()),
        "batch_size": settings.embedding_batch_size,
        "requests_per_minute": settings.embedding_requests_per_minute,
        "preparation": preparation,
        "provider_calls": 0,
        "embedding_calls": 0,
    }
    if plan:
        cache = Cache(cache_path, read_only=True)
        try:
            uncached = [
                job
                for job in selected
                if not ((entry := cache.get(job)) and entry["vector"] is not None)
            ]
            cached = len(selected) - len(uncached)
        finally:
            cache.close()
        return {
            **report,
            "mode": "plan",
            "cached_vectors": cached,
            "uncached_jobs": len(selected) - cached,
            "minimum_embedding_batches": len(
                list(batches(uncached, settings.embedding_batch_size))
            ),
            "note": "Local estimate; Qdrant may supply recoverable results. No network or writes.",
        }
    destination = (
        data_dir
        / "reports"
        / ("embedding_validation.json" if validate_only else "embedding_generation.json")
    )

    def checkpoint(stats):
        report["progress"] = dict(stats)
        report["updated_at"] = now()
        if provider:
            report.update(
                provider_calls=provider.calls,
                embedding_calls=provider.embedding_calls,
                retries=provider.retries,
                provider_reported_tokens=provider.reported_tokens,
            )
        atomic_bytes(destination, (json.dumps(report, indent=2) + "\n").encode())

    cache = provider = sink = None
    try:
        # Same lock as source ingestion avoids competing writers while source bytes are used.
        with single_run(data_dir):
            cache = Cache(cache_path, read_only=validate_only)
            provider = Gemini(settings, data_dir)
            if not validate_only:
                # Preserve a legacy retry deadline before the live progress report is refreshed.
                provider.persist_cooldown()
            sink = VectorSink(settings, snapshot)
            report["status"] = "running"
            result = process(
                selected,
                cache,
                provider,
                sink,
                batch_size=settings.embedding_batch_size,
                validate_only=validate_only,
                cache_only=cache_only,
                retry_failed=retry_failed,
                progress=checkpoint,
            )
            snapshot.unchanged()
            report["status"] = "passed" if result["complete"] else "incomplete"
            report["full_manifest_complete"] = result["complete"] and len(selected) == len(jobs)
            checkpoint(result)
    except KeyboardInterrupt:
        report["status"] = "interrupted"
        checkpoint(report.get("progress", {}))
        raise
    except Exception as error:
        report.update(status="failed", error_type=type(error).__name__)
        checkpoint(report.get("progress", {}))
        raise
    finally:
        if sink:
            sink.close()
        if provider:
            provider.close()
        if cache:
            cache.close()
    return report
