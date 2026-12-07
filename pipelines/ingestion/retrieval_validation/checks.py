import math
import random
import statistics
import time

from ..databases.embeddings import point_id
from ..embeddings.models import marker

SCORE_TOLERANCE = 2e-5
MODES = (
    ("text_self", "text", "text", False),
    ("image_self", "image", "image", False),
    ("description_neighbors", "text", "text", True),
    ("visual_neighbors", "image", "image", True),
    ("text_to_image", "text", "image", False),
    ("image_to_text", "image", "text", False),
)


def cosine(left, right):
    return math.fsum(a * b for a, b in zip(left, right, strict=True)) / (
        math.hypot(*left) * math.hypot(*right)
    )


def query_body(job, vector, target, snapshot_id, top_k, exclude_self):
    body = {
        "query": vector,
        "using": target,
        "limit": top_k,
        "with_payload": True,
        "with_vector": False,
        "params": {"exact": True},
        "filter": {
            "must": [
                {"key": "snapshot_id", "match": {"value": snapshot_id}},
                {"key": "embedding_model", "match": {"value": job["model"]}},
                {"key": "embedding_dimension", "match": {"value": job["dimension"]}},
                {"has_vector": target},
            ]
        },
    }
    if exclude_self:
        body["filter"]["must_not"] = [{"has_id": [job["point_id"]]}]
    return body


def check_hits(hits, query_id, scores, targets, sql_products, top_k, exclude_self):
    if len(hits) != min(top_k, len(scores)):
        raise ValueError("Retrieval returned an unexpected result count")
    ranked = sorted(scores.values(), reverse=True)
    cutoff = ranked[min(top_k, len(ranked)) - 1] if ranked else None
    previous, seen, result = math.inf, set(), []
    for hit in hits:
        data = hit.get("payload", {})
        pid = data.get("product_id")
        if pid not in scores or pid not in sql_products or pid not in targets:
            raise ValueError("Retrieved product missing from verified vector corpus/PostgreSQL")
        if hit["id"] != point_id(pid) or pid in seen or (exclude_self and pid == query_id):
            raise ValueError("Duplicate, mismatched or excluded product in retrieval results")
        seen.add(pid)
        product = sql_products[pid]
        if (
            data.get("barcode") != product["barcode"]
            or data.get("product_name") != product["product_name"]
        ):
            raise ValueError("Retrieved payload disagrees with PostgreSQL product")
        job = targets[pid]["job"]
        if (
            data.get("embedding_model") != job["model"]
            or data.get("embedding_dimension") != job["dimension"]
        ):
            raise ValueError("Retrieved embedding model/dimension mismatch")
        if data.get(marker(job)) != job["cache_key"]:
            raise ValueError("Retrieved embedding lacks matching provenance")
        score = hit.get("score")
        if (
            isinstance(score, bool)
            or not isinstance(score, (int, float))
            or not math.isfinite(score)
        ):
            raise ValueError("Invalid retrieval similarity score")
        if abs(score - scores[pid]) > SCORE_TOLERANCE or score > previous + SCORE_TOLERANCE:
            raise ValueError("Retrieval score or ordering differs from cosine reference")
        if score < cutoff - SCORE_TOLERANCE:
            raise ValueError("Retrieved hit is outside exact top-k, including score ties")
        previous = score
        source = sql_products[query_id]
        result.append(
            {
                "product_id": pid,
                "barcode": product["barcode"],
                "product_name": product["product_name"],
                "score": score,
                "same_product": pid == query_id,
                "shared_brands": sorted(
                    set(source["brand_normalized"]) & set(product["brand_normalized"])
                ),
                "shared_categories": sorted(
                    set(source["category_normalized"]) & set(product["category_normalized"])
                ),
            }
        )
    if hits and abs(hits[0]["score"] - ranked[0]) > SCORE_TOLERANCE:
        raise ValueError("Best retrieval score differs from exhaustive cosine reference")
    return result


def run_checks(service, ready, sql_products, snapshot_id, *, sample_count=20, top_k=5, seed=42):
    summaries, examples = {}, []
    for index, (name, source, target, exclude_self) in enumerate(MODES):
        # Cross-modal identity diagnostics require both source and target vectors to exist.
        eligible = sorted(set(ready[source]) & set(ready[target]))
        if exclude_self and len(ready[target]) < 2:
            eligible = []
        sample = sorted(
            random.Random(seed + index).sample(eligible, min(sample_count, len(eligible)))
        )
        timings, ranks, overlaps = [], [], []
        for pid in sample:
            entry = ready[source][pid]
            scores = {
                candidate: cosine(entry["query_vector"], item["stored_vector"])
                for candidate, item in ready[target].items()
                if not (exclude_self and candidate == pid)
            }
            body = query_body(
                entry["job"], entry["query_vector"], target, snapshot_id, top_k, exclude_self
            )
            start = time.perf_counter()
            answer = service.request("POST", service.path + "/points/query", body)
            timings.append((time.perf_counter() - start) * 1000)
            hits = check_hits(
                answer["points"], pid, scores, ready[target], sql_products, top_k, exclude_self
            )
            rank = next((i for i, hit in enumerate(hits, 1) if hit["same_product"]), None)
            ranks.append(rank)
            overlaps.append(any(hit["shared_brands"] or hit["shared_categories"] for hit in hits))
            examples.append(
                {
                    "mode": name,
                    "query_product_id": pid,
                    "query_product_name": sql_products[pid]["product_name"],
                    "query_description_excerpt": sql_products[pid]["search_text"][:240],
                    "query_vector_origin": "existing_completed_embedding",
                    "same_product_rank_in_results": rank,
                    "hits": hits,
                }
            )
        summaries[name] = {
            "source_modality": source,
            "target_modality": target,
            "exclude_query_product": exclude_self,
            "eligible_query_products": len(eligible),
            "search_corpus_size": len(ready[target]),
            "queries": len(sample),
            "result_ids_checked": sum(len(e["hits"]) for e in examples if e["mode"] == name),
            "exact_cosine_checks_passed": len(sample),
            "postgresql_mappings_passed": True,
            "same_product_top1": sum(rank == 1 for rank in ranks) if not exclude_self else None,
            "same_product_top_k": sum(rank is not None for rank in ranks)
            if not exclude_self
            else None,
            "same_product_recall_at_k": round(
                sum(rank is not None for rank in ranks) / len(sample), 4
            )
            if sample and not exclude_self
            else None,
            "queries_with_brand_or_category_overlap": sum(overlaps),
            "qdrant_latency_ms_mean": round(statistics.mean(timings), 2) if timings else None,
            "qdrant_latency_ms_max": round(max(timings), 2) if timings else None,
            "status": "passed" if sample else "not_available",
        }
    return summaries, examples
