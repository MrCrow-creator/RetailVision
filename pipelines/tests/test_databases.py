import copy
import json
from uuid import UUID

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError

from ingestion.canonicalization.images import inspect_image
from ingestion.canonicalization.transform import cell, transform
from ingestion.databases.config import DatabaseSettings
from ingestion.databases.embeddings import payload, point_id, prepare
from ingestion.databases.graph_model import projection
from ingestion.databases.qdrant import INDEXES, Qdrant
from ingestion.databases.source import Snapshot, sql_rows
from ingestion.openfoodfacts.models import normalize
from ingestion.openfoodfacts.storage import digest
from ingestion.retail.schema import TABLES


@pytest.fixture
def settings():
    return DatabaseSettings(
        _env_file=None, gemini_embedding_model="gemini-embedding-2", embedding_dimension=1536
    )


@pytest.fixture
def snapshot(tmp_path):
    Image.new("RGB", (80, 100)).save(tmp_path / "front.jpg")
    product, _ = normalize(
        {
            "code": "00000758",
            "product_name": "Fixture food",
            "brands": "Fixture",
            "categories_tags": ["en:snacks"],
        }
    )
    row = {k: cell(v) for k, v in product.model_dump().items()}
    row["image_path"] = "front.jpg"
    product = transform(row, inspect_image("front.jpg", tmp_path))
    retail = {table: [] for table in TABLES}
    retail["stores"] = [
        {"store_id": "STORE_001", "store_name": "Fixture store 1"},
        {"store_id": "STORE_002", "store_name": "Fixture store 2"},
    ]
    retail["shelves"] = [
        {
            "shelf_id": "SHELF_001_01",
            "store_id": "STORE_001",
            "shelf_name": "Fixture shelf",
            "category": "General Grocery",
        }
    ]
    retail["promotions"] = [{"promotion_id": "PROMO_001", "promotion_name": "Fixture offer"}]
    retail["product_promotions"] = [
        {
            "placement_id": f"PLC_{index}",
            "product_id": product.product_id,
            "store_id": f"STORE_{index:03d}",
            "shelf_id": "SHELF_001_01",
            "promotion_id": "PROMO_001",
        }
        for index in (1, 2)
    ]
    return Snapshot([product], retail, {}, {}, "fixture-snapshot")


@pytest.mark.parametrize("dimension", [128, 768, 1536, 3072])
def test_documented_dimensions_supported(dimension):
    assert (
        DatabaseSettings(_env_file=None, embedding_dimension=dimension).embedding_dimension
        == dimension
    )


@pytest.mark.parametrize(
    "values",
    [
        {"embedding_dimension": 64},
        {"embedding_dimension": 4096},
        {"gemini_embedding_model": "invented-model"},
        {"qdrant_collection": "bad/name"},
    ],
)
def test_unsupported_configuration_fails(values):
    with pytest.raises(ValidationError):
        DatabaseSettings(_env_file=None, **values)


def test_credentials_are_redacted_in_configuration_representation():
    settings = DatabaseSettings(
        _env_file=None,
        postgres_url="postgresql://a:sensitive@host/db",
        neo4j_password="sensitive",
        qdrant_api_key="sensitive",
    )
    assert "sensitive" not in repr(settings)


def test_qdrant_address_is_deterministic_and_preserves_canonical_id(snapshot, settings):
    product = snapshot.products[0]
    address = point_id(product.product_id)
    assert UUID(address).version == 5
    assert address == point_id(product.product_id)
    assert address != point_id("OFF_12345678")
    assert payload(product, snapshot.snapshot_id, settings)["product_id"] == "OFF_00000758"


def test_embedding_manifest_is_deterministic_and_separate_per_modality(
    snapshot, settings, tmp_path
):
    first, report = prepare(snapshot, settings, tmp_path)
    second, _ = prepare(snapshot, settings, tmp_path)
    assert first == second
    jobs = [json.loads(line) for line in first.splitlines()]
    assert {job["modality"] for job in jobs} == {"text", "image"}
    assert len({job["cache_key"] for job in jobs}) == 2
    assert all(job["inputs_per_embedding"] == 1 for job in jobs)
    assert all("vector" not in job for job in jobs)
    assert report["provider_calls"] == 0
    changed, _ = prepare(
        snapshot, settings.model_copy(update={"embedding_dimension": 768}), tmp_path
    )
    assert changed != first


def test_image_checksum_change_blocks_embedding_preparation(snapshot, settings, tmp_path):
    Image.new("RGB", (90, 100)).save(tmp_path / "front.jpg")
    with pytest.raises(ValueError, match="checksum"):
        prepare(snapshot, settings, tmp_path)


def test_unavailable_image_is_not_scheduled(snapshot, settings, tmp_path):
    snapshot.products[0] = snapshot.products[0].model_copy(update={"image_valid": False})
    _, report = prepare(snapshot, settings, tmp_path)
    assert report["image_jobs"] == 0
    assert report["text_jobs"] == 1


def test_graph_preserves_multi_store_promotion_scope_and_omits_exact_stock(snapshot):
    rows = sql_rows(snapshot)
    nodes, edges = projection(rows)
    assert len(edges["HAS_PROMOTION"]) == 2
    assert len({edge["properties"]["edge_key"] for edge in edges["HAS_PROMOTION"]}) == 2
    assert {edge["properties"]["store_id"] for edge in edges["HAS_PROMOTION"]} == {
        "STORE_001",
        "STORE_002",
    }
    assert nodes["Product"][0]["product_id"] == "OFF_00000758"
    assert all(
        "stock" not in node and "current_price" not in node
        for rows in nodes.values()
        for node in rows
    )
    assert all(row["is_synthetic"] for row in rows["product_promotions"])


def test_missing_category_never_becomes_synthetic_general_grocery(snapshot):
    snapshot.products[0] = snapshot.products[0].model_copy(update={"category_normalized": []})
    rows = sql_rows(snapshot)
    assert rows["categories"] == rows["product_categories"] == []
    assert projection(rows)[0]["Category"] == []


def mock_qdrant(settings, snapshot, initial_points=None, dimension=1536):
    state = {"points": copy.deepcopy(initial_points or []), "writes": []}

    def handler(request):
        body = json.loads(request.content) if request.content else {}
        if request.url.path.endswith("/points/scroll"):
            result = {"points": state["points"], "next_page_offset": None}
        elif request.method == "PUT" and request.url.path.endswith("/points"):
            assert body["update_mode"] == "insert_only"
            assert all(point["vector"] == {} for point in body["points"])
            state["writes"].append(body)
            state["points"].extend(body["points"])
            result = {"status": "completed"}
        else:
            assert request.method == "GET", "Unexpected mutation on collection/payload indexes"
            result = {
                "config": {
                    "params": {
                        "vectors": {
                            name: {"size": dimension, "distance": "Cosine"}
                            for name in ("text", "image")
                        }
                    }
                },
                "payload_schema": {name: {"data_type": kind} for name, kind in INDEXES.items()},
            }
        return httpx.Response(200, json={"result": result})

    service = Qdrant(settings)
    service.client.close()
    service.client = httpx.Client(
        base_url="http://qdrant.test", transport=httpx.MockTransport(handler)
    )
    return service, state


def test_empty_vectors_only_on_new_points_and_repeat_load_has_no_writes(settings, snapshot):
    service, state = mock_qdrant(settings, snapshot)
    try:
        assert service.run(snapshot)["points"] == 1
        assert len(state["writes"]) == 1
        assert service.run(snapshot)["points"] == 1
        assert len(state["writes"]) == 1
    finally:
        service.client.close()


def test_existing_future_vectors_survive_metadata_reload(settings, snapshot):
    product = snapshot.products[0]
    point = {
        "id": point_id(product.product_id),
        "payload": payload(product, snapshot.snapshot_id, settings),
        "vector": {"text": [0.25] * 1536},
    }  # Unit-test fixture only; no server write.
    service, state = mock_qdrant(settings, snapshot, [point])
    try:
        assert service.run(snapshot)["populated_vectors"]["text"] == 1
        assert not state["writes"]
        assert state["points"] == [point]
    finally:
        service.client.close()


def test_existing_collection_dimension_mismatch_is_not_recreated(settings, snapshot):
    service, state = mock_qdrant(settings, snapshot, dimension=768)
    try:
        with pytest.raises(ValueError, match="configuration mismatch"):
            service.run(snapshot)
        assert state["writes"] == []
    finally:
        service.client.close()


def test_wrong_payload_product_or_snapshot_fails(settings, snapshot):
    expected = {
        point_id(p.product_id): payload(p, snapshot.snapshot_id, settings)
        for p in snapshot.products
    }
    point = {
        "id": next(iter(expected)),
        "payload": {**next(iter(expected.values())), "snapshot_id": "wrong"},
    }
    with pytest.raises(ValueError, match="snapshot mismatch"):
        Qdrant.verify_payloads([point], expected, require_all=True)
    with pytest.raises(ValueError, match="count/identity"):
        Qdrant.verify_payloads([], expected, require_all=True)


def test_source_mutation_detected(snapshot, tmp_path):
    path = tmp_path / "source.csv"
    path.write_text("source")
    snapshot.files = {path: digest(path)}
    snapshot.unchanged()
    path.write_text("changed")
    with pytest.raises(ValueError, match="Source data changed"):
        snapshot.unchanged()
