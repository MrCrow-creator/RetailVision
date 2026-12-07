from .models import batches, marker, same_vector, vector_values
from .provider import ProviderError


def process(
    jobs,
    cache,
    provider,
    sink,
    *,
    batch_size=6,
    validate_only=False,
    cache_only=False,
    retry_failed=False,
    progress=None,
):
    stats = {
        "selected_jobs": len(jobs),
        "ready": 0,
        "generated": 0,
        "uploaded": 0,
        "remote_recovered": 0,
        "skipped_ready": 0,
        "skipped_failed": 0,
        "pending": 0,
        "failed": 0,
        "errors": [],
    }
    sink.setup()  # Must pass before any paid provider call.
    offset = 0
    for batch in batches(jobs, batch_size):
        generate, upload = [], []
        try:
            points = sink.fetch(batch)
            for job in batch:
                stored = cache.get(job)
                local = stored["vector"] if stored else None
                point = points[job["point_id"]]
                remote = point.get("vector", {}).get(job["vector_name"])
                claimed = point["payload"].get(marker(job))
                if claimed not in (None, job["cache_key"]):
                    raise ValueError("Qdrant embedding provenance conflict")
                if remote is not None:
                    vector_values(remote, job["dimension"])
                    if local is not None and not same_vector(remote, local):
                        raise ValueError("Qdrant embedding differs from cached vector")
                    if local is None and claimed is None:
                        raise ValueError(
                            "Unattributed existing vector; refusing to overwrite or adopt it"
                        )
                    if claimed == job["cache_key"]:
                        if not validate_only:
                            if local is None:
                                cache.save_vectors([job], [remote])
                                stats["remote_recovered"] += 1
                            cache.status([job], "uploaded")
                        stats["ready"] += 1
                        stats["skipped_ready"] += 1
                        continue
                if local is not None:
                    upload.append(job)
                elif claimed is not None:
                    raise ValueError(
                        "Previously completed embedding missing from both cache and Qdrant"
                    )
                elif stored and stored["status"] == "failed" and not retry_failed:
                    stats["skipped_failed"] += 1
                else:
                    generate.append(job)
            if validate_only:
                stats["pending"] += len(upload) + len(generate)
                continue
            if upload:
                # Recover durable results even if new generation is blocked by quota.
                sink.upload(upload, cache)
                stats["uploaded"] += len(upload)
                stats["ready"] += len(upload)
                upload = []
            if generate and not cache_only:
                values = provider.embed(generate)
                cache.save_vectors(generate, values)
                stats["generated"] += len(generate)
                upload.extend(generate)
            else:
                stats["pending"] += len(generate)
            if upload:
                sink.upload(upload, cache)
                stats["uploaded"] += len(upload)
                stats["ready"] += len(upload)
        except ProviderError as error:
            code = str(error)
            # Configuration/quota/transport failures remain retryable without quarantining input.
            if code in {
                "gemini_http_400",
                "invalid_embedding_vector",
                "embedding_response_count_mismatch",
            }:
                cache.status(generate, "failed", code)
                stats["failed"] += len(generate)
            stats["errors"].append({"code": code, "batch_offset": offset, **error.details})
            break
        except (ValueError, OSError) as error:
            # Keep cached vectors on upload/cache errors; never regenerate them.
            stats["errors"].append(
                {
                    "code": type(error).__name__,
                    "batch_offset": offset,
                    "reason": str(error) if type(error) is ValueError else "Local I/O error",
                }
            )
            break
        finally:
            if progress:
                progress(stats)
            offset += len(batch)
    stats["remaining"] = stats["selected_jobs"] - stats["ready"]
    stats["complete"] = stats["remaining"] == 0 and not stats["errors"]
    return stats
