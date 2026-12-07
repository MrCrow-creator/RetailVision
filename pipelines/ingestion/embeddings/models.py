import math

from ..openfoodfacts.storage import fingerprint

CONTRACT_FIELDS = ("product_id", "modality", "source_sha256", "model", "dimension", "preprocessing")


def contract(job):
    result = {key: job[key] for key in CONTRACT_FIELDS}
    if fingerprint(result) != job["cache_key"]:
        raise ValueError("Embedding job cache key does not match its content contract")
    return result


def vector_values(values, dimension, *, normalize=False):
    if not isinstance(values, list) or len(values) != dimension:
        raise ValueError("Embedding vector dimension mismatch")
    if any(
        isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
        for v in values
    ):
        raise ValueError("Embedding contains non-finite or non-numeric values")
    norm = math.hypot(*values)
    if not math.isfinite(norm) or norm <= 1e-12:
        raise ValueError("Embedding vector is zero or has an invalid norm")
    return [v / norm for v in values] if normalize else values


def same_vector(left, right):
    return len(left) == len(right) and all(
        math.isclose(a, b, rel_tol=1e-5, abs_tol=1e-6) for a, b in zip(left, right, strict=True)
    )


def marker(job):
    return f"embedding_{job['modality']}_cache_key"


def batches(jobs, size):
    batch, images = [], 0
    for job in jobs:
        is_image = job["modality"] == "image"
        if batch and (len(batch) >= size or (is_image and images == 6)):
            yield batch
            batch, images = [], 0
        batch.append(job)
        images += int(is_image)
    if batch:
        yield batch
