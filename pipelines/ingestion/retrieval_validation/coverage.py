import math
from collections import Counter

from ..databases.embeddings import payload, point_id
from ..databases.qdrant import Qdrant
from ..embeddings.models import contract, marker, same_vector, vector_values
from ..openfoodfacts.storage import fingerprint


def inspect_coverage(jobs, cache, points, products, settings, snapshot_id):
    expected = {point_id(p.product_id): payload(p, snapshot_id, settings) for p in products}
    Qdrant.verify_payloads(points, expected, require_all=True)
    by_id = {point["id"]: point for point in points}
    pairs, keys = set(), set()
    ready = {"text": {}, "image": {}}
    counts = {
        name: Counter(
            targets=0,
            verified=0,
            pending=0,
            cached_only=0,
            remote_only=0,
            unmarked=0,
            failed=0,
            conflicts=0,
        )
        for name in ready
    }
    rows, errors = [], []
    for job in jobs:
        contract(job)
        pair = (job["point_id"], job["vector_name"])
        if (
            job["cache_key"] in keys
            or pair in pairs
            or job["vector_name"] != job["modality"]
            or job["point_id"] != point_id(job["product_id"])
        ):
            raise ValueError("Duplicate or mismatched manifest job identity")
        pairs.add(pair)
        keys.add(job["cache_key"])
        counts[job["modality"]]["targets"] += 1
        point = by_id[job["point_id"]]
        stored = cache.get(job)
        local = stored["vector"] if stored else None
        remote = (point.get("vector") or {}).get(job["vector_name"])
        claimed = point["payload"].get(marker(job))
        state = "pending"
        if claimed not in (None, job["cache_key"]):
            state = "conflicts"
        if remote is not None:
            vector_values(remote, job["dimension"])
            if abs(math.hypot(*remote) - 1) > 1e-4:
                raise ValueError("Stored cosine vector is not unit-normalized")
            if state != "conflicts":
                if local is not None and not same_vector(local, remote):
                    state = "conflicts"
                elif claimed is None:
                    state = "unmarked"
                elif local is None:
                    state = "remote_only"
                else:
                    state = "verified"
                    ready[job["modality"]][job["product_id"]] = {
                        "job": job,
                        "query_vector": local,
                        "stored_vector": remote,
                    }
        elif state != "conflicts":
            if local is not None:
                state = "cached_only"
            elif claimed is not None or (stored and stored["status"] == "uploaded"):
                state = "conflicts"
            elif stored and stored["status"] == "failed":
                state = "failed"
        counts[job["modality"]][state] += 1
        if state == "conflicts" or (state == "unmarked" and local is None):
            errors.append(
                {"product_id": job["product_id"], "modality": job["modality"], "state": state}
            )
        rows.append(
            {
                "product_id": job["product_id"],
                "modality": job["modality"],
                "point_id": job["point_id"],
                "cache_key": job["cache_key"],
                "manifest_status": job["status"],
                "cache_status": stored["status"] if stored else "absent",
                "cache_present": local is not None,
                "qdrant_present": remote is not None,
                "provenance_matches": claimed == job["cache_key"],
                "state": state,
            }
        )
    for point in points:
        for name in point.get("vector") or {}:
            if (point["id"], name) not in pairs:
                errors.append({"point_id": point["id"], "state": "vector_without_manifest_job"})
    unreferenced = 0
    if cache.connection:
        cached_keys = {
            row[0] for row in cache.connection.execute("SELECT cache_key FROM embedding_jobs")
        }
        unreferenced = len(cached_keys - keys)
    completed = sum(len(items) for items in ready.values())
    summary = {
        "total_jobs": len(jobs),
        "unique_cache_keys": len(keys),
        "qdrant_product_points": len(points),
        "duplicate_manifest_jobs": 0,
        "verified_embeddings": completed,
        "remaining_jobs": len(jobs) - completed,
        "full_manifest_complete": completed == len(jobs),
        "per_modality": {name: dict(values) for name, values in counts.items()},
        "paired_products": len(set(ready["text"]) & set(ready["image"])),
        "unreferenced_cache_entries": unreferenced,
        "errors": errors,
        "inventory_fingerprint": fingerprint(sorted(rows, key=lambda row: row["cache_key"])),
        "manifest_status_semantics": (
            "Immutable preparation intent; completion is joined from cache and Qdrant."
        ),
    }
    return summary, rows, ready
