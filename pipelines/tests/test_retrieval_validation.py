import copy
import math
from types import SimpleNamespace

import pytest

from ingestion.databases.config import DatabaseSettings
from ingestion.databases.embeddings import payload, point_id
from ingestion.embeddings.cache import Cache
from ingestion.embeddings.models import marker
from ingestion.embeddings.provider import Gemini
from ingestion.openfoodfacts.storage import fingerprint
from ingestion.retrieval_validation import runner
from ingestion.retrieval_validation.checks import check_hits, query_body, run_checks
from ingestion.retrieval_validation.coverage import inspect_coverage


def vector(x, y):
    norm = math.hypot(x, y)
    return [x / norm, y / norm] + [0.0] * 126


@pytest.fixture
def corpus(tmp_path):
    settings = DatabaseSettings(_env_file=None, embedding_dimension=128)
    products, jobs, points, sql_products = [], [], [], {}
    cache = Cache(tmp_path / "embeddings/embedding_cache.sqlite3")
    for number, (x, y) in enumerate(((1, 0), (4, 3), (0, 1)), 1):
        pid = f"OFF_{number:08d}"
        product = SimpleNamespace(
            product_id=pid,
            barcode=f"{number:08d}",
            product_name=f"Fixture {number}",
            brand_normalized=["fixture"],
            category_normalized=["en:snacks"],
            source="Open Food Facts",
            image_valid=True,
            image_path=f"{pid}.jpg",
            nutrition_review_required=False,
        )
        products.append(product)
        sql_products[pid] = {
            "product_id": pid,
            "barcode": product.barcode,
            "product_name": product.product_name,
            "brand_normalized": product.brand_normalized,
            "category_normalized": product.category_normalized,
            "search_text": f"Product: Fixture {number}",
        }
        point = {
            "id": point_id(pid),
            "payload": payload(product, "fixture", settings),
            "vector": {},
        }
        for modality in ("text", "image"):
            contract = {
                "product_id": pid,
                "modality": modality,
                "source_sha256": fingerprint([pid, modality]),
                "model": "gemini-embedding-2",
                "dimension": 128,
                "preprocessing": "fixture-v1",
            }
            job = {
                **contract,
                "cache_key": fingerprint(contract),
                "point_id": point_id(pid),
                "vector_name": modality,
                "status": "pending",
            }
            jobs.append(job)
            if number == 1 or (number == 2 and modality == "text"):
                values = vector(x, y)
                cache.save_vectors([job], [values])
                cache.status([job], "uploaded")
                point["vector"][modality] = values
                point["payload"][marker(job)] = job["cache_key"]
        points.append(point)
    yield SimpleNamespace(
        settings=settings,
        products=products,
        jobs=jobs,
        points=points,
        cache=cache,
        sql=sql_products,
        data_dir=tmp_path,
    )
    cache.close()


def audit(data):
    return inspect_coverage(
        data.jobs, data.cache, data.points, data.products, data.settings, "fixture"
    )


def test_coverage_joins_manifest_cache_and_qdrant_without_mutation(corpus):
    original_points, original_jobs = copy.deepcopy(corpus.points), copy.deepcopy(corpus.jobs)
    summary, rows, ready = audit(corpus)
    assert summary["verified_embeddings"] == 3
    assert summary["remaining_jobs"] == 3
    assert summary["per_modality"]["text"]["verified"] == 2
    assert summary["per_modality"]["image"]["verified"] == 1
    assert summary["paired_products"] == 1
    assert not summary["errors"]
    assert all(row["manifest_status"] == "pending" for row in rows)
    assert len(ready["text"]) == 2
    assert corpus.points == original_points and corpus.jobs == original_jobs


def test_duplicate_manifest_identity_rejected(corpus):
    corpus.jobs.append(copy.deepcopy(corpus.jobs[0]))
    with pytest.raises(ValueError, match="Duplicate"):
        audit(corpus)


@pytest.mark.parametrize(
    "field,value",
    [
        ("product_id", "OFF_MISSING"),
        ("barcode", "99999999"),
        ("embedding_model", "other"),
        ("snapshot_id", "wrong"),
    ],
)
def test_point_identity_and_payload_drift_rejected(corpus, field, value):
    corpus.points[0]["payload"][field] = value
    with pytest.raises(ValueError, match="payload/model/snapshot"):
        audit(corpus)


def test_conflicting_or_unattributed_vectors_reported(corpus):
    corpus.points[0]["vector"]["text"] = vector(0, 1)
    summary, _, _ = audit(corpus)
    assert summary["per_modality"]["text"]["conflicts"] == 1
    assert summary["errors"]


def test_unexpected_modality_and_unknown_vector_are_not_accepted(corpus):
    corpus.points[2]["vector"]["image"] = vector(0, 1)  # No cache or provenance.
    corpus.points[2]["vector"]["audio"] = vector(0, 1)
    summary, _, _ = audit(corpus)
    assert summary["per_modality"]["image"]["unmarked"] == 1
    assert any(error["state"] == "vector_without_manifest_job" for error in summary["errors"])


def test_cached_but_missing_remote_is_recoverable_without_generation(corpus):
    corpus.points[0]["vector"].pop("text")
    summary, _, _ = audit(corpus)
    assert summary["per_modality"]["text"]["cached_only"] == 1
    assert summary["verified_embeddings"] == 2


def test_invalid_dimensions_and_cache_corruption_fail(corpus):
    corpus.points[0]["vector"]["image"] = [1.0]
    with pytest.raises(ValueError, match="dimension"):
        audit(corpus)
    corpus.points[0]["vector"]["image"] = vector(1, 0)
    corpus.cache.connection.execute("UPDATE embedding_jobs SET vector_sha256='corrupt'")
    corpus.cache.connection.commit()
    with pytest.raises(ValueError, match="checksum"):
        audit(corpus)


def hit(data, number, modality, score):
    point = data.points[number - 1]
    return {"id": point["id"], "payload": copy.deepcopy(point["payload"]), "score": score}


def test_exact_cosine_ranking_and_postgres_mapping(corpus):
    _, _, ready = audit(corpus)
    ids = sorted(ready["text"])
    results = check_hits(
        [hit(corpus, 1, "text", 1), hit(corpus, 2, "text", 0.8)],
        ids[0],
        {ids[0]: 1.0, ids[1]: 0.8},
        ready["text"],
        corpus.sql,
        2,
        False,
    )
    assert results[0]["same_product"]
    assert results[1]["product_name"] == "Fixture 2"


@pytest.mark.parametrize(
    "fault",
    [
        "sql_missing",
        "bad_id",
        "wrong_barcode",
        "wrong_model",
        "no_provenance",
        "nan_score",
        "bad_score",
        "out_of_order",
        "duplicate",
    ],
)
def test_invalid_retrieval_results_fail(corpus, fault):
    _, _, ready = audit(corpus)
    ids = sorted(ready["text"])
    hits = [hit(corpus, 1, "text", 1), hit(corpus, 2, "text", 0.8)]
    if fault == "sql_missing":
        del corpus.sql[ids[0]]
    elif fault == "bad_id":
        hits[0]["id"] = "invalid"
    elif fault == "wrong_barcode":
        hits[0]["payload"]["barcode"] = "99999999"
    elif fault == "wrong_model":
        hits[0]["payload"]["embedding_model"] = "wrong"
    elif fault == "no_provenance":
        hits[0]["payload"].pop("embedding_text_cache_key")
    elif fault == "nan_score":
        hits[0]["score"] = float("nan")
    elif fault == "bad_score":
        hits[0]["score"] = 0.2
    elif fault == "out_of_order":
        hits.reverse()
    elif fault == "duplicate":
        hits[1] = copy.deepcopy(hits[0])
    with pytest.raises(ValueError):
        check_hits(hits, ids[0], {ids[0]: 1, ids[1]: 0.8}, ready["text"], corpus.sql, 2, False)


def test_ties_do_not_require_the_query_product_to_rank_first(corpus):
    _, _, ready = audit(corpus)
    ids = sorted(ready["text"])
    result = check_hits(
        [hit(corpus, 2, "text", 1)],
        ids[0],
        {ids[0]: 1, ids[1]: 1},
        ready["text"],
        corpus.sql,
        1,
        False,
    )
    assert result[0]["same_product"] is False


def test_lower_scoring_hit_cannot_replace_an_exact_top_k_neighbor(corpus):
    job = corpus.jobs[4]  # Text job for the third fixture product.
    corpus.cache.save_vectors([job], [vector(0, 1)])
    corpus.cache.status([job], "uploaded")
    corpus.points[2]["vector"]["text"] = vector(0, 1)
    corpus.points[2]["payload"][marker(job)] = job["cache_key"]
    _, _, ready = audit(corpus)
    ids = sorted(ready["text"])
    with pytest.raises(ValueError, match="outside exact top-k"):
        check_hits(
            [hit(corpus, 1, "text", 1), hit(corpus, 3, "text", 0)],
            ids[0],
            dict(zip(ids, (1, 0.8, 0), strict=True)),
            ready["text"],
            corpus.sql,
            2,
            False,
        )


def test_leave_one_out_query_filters_self_and_missing_vectors(corpus):
    job = corpus.jobs[0]
    body = query_body(job, vector(1, 0), "image", "fixture", 5, True)
    assert body["using"] == "image" and body["params"]["exact"]
    assert {"has_vector": "image"} in body["filter"]["must"]
    assert body["filter"]["must_not"] == [{"has_id": [job["point_id"]]}]
    assert body["query"] == vector(1, 0)


class LocalQueryService:
    path = "/collections/unit-test"

    def __init__(self, data):
        self.data = data
        self.client = SimpleNamespace(close=lambda: None)

    def setup(self, validate_only):
        assert validate_only
        return {mode: {"size": 128, "distance": "Cosine"} for mode in ("text", "image")}

    def points(self):
        return copy.deepcopy(self.data.points)

    def request(self, method, path, body):
        assert method == "POST" and path.endswith("/points/query")
        excluded = {
            identifier
            for clause in body["filter"].get("must_not", [])
            for identifier in clause["has_id"]
        }
        result = []
        for point in self.data.points:
            values = point["vector"].get(body["using"])
            if values is not None and point["id"] not in excluded:
                # Independent fixture oracle: fixture vectors are unit-normalized.
                score = sum(a * b for a, b in zip(body["query"], values, strict=True))
                result.append({"id": point["id"], "payload": point["payload"], "score": score})
        return {"points": sorted(result, key=lambda row: -row["score"])[: body["limit"]]}


def test_retrieval_modes_are_deterministic_and_provider_free(corpus, monkeypatch):
    monkeypatch.setattr(Gemini, "request", lambda *a, **k: pytest.fail("Gemini must not be called"))
    _, _, ready = audit(corpus)
    first, examples = run_checks(
        LocalQueryService(corpus), ready, corpus.sql, "fixture", sample_count=2, top_k=2
    )
    _, repeated = run_checks(
        LocalQueryService(corpus), ready, corpus.sql, "fixture", sample_count=2, top_k=2
    )
    assert examples == repeated
    assert first["text_self"]["queries"] == 2
    assert first["visual_neighbors"]["status"] == "not_available"
    assert first["text_to_image"]["queries"] == 1


def test_validation_runner_preserves_cache_and_manifest(corpus, monkeypatch):
    monkeypatch.setattr(Gemini, "request", lambda *a, **k: pytest.fail("Gemini must not be called"))
    manifest = corpus.data_dir / "embeddings/product_embedding_manifest.jsonl"
    manifest.write_text("immutable fixture manifest\n")
    original = manifest.read_bytes()
    snapshot = SimpleNamespace(
        products=corpus.products, snapshot_id="fixture", unchanged=lambda: None
    )
    monkeypatch.setattr(
        runner, "load_jobs", lambda *args: (snapshot, corpus.jobs, {}, "fixture-hash")
    )
    monkeypatch.setattr(
        runner.postgres,
        "run",
        lambda *args, **kwargs: (
            {"content_matches_source": True},
            {"products": list(corpus.sql.values())},
        ),
    )
    monkeypatch.setattr(runner, "Qdrant", lambda _: LocalQueryService(corpus))
    result = runner.execute(corpus.settings, corpus.data_dir, sample_count=2, top_k=2)
    assert result["status"] == "passed" and result["gemini_calls"] == 0
    assert not result["coverage"]["full_manifest_complete"]
    assert result["checkpoints_unchanged"] and result["qdrant_unchanged"]
    assert manifest.read_bytes() == original
    assert (corpus.data_dir / "reports/embedding_job_coverage.jsonl").exists()
