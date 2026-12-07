import asyncio
import base64
import io
import json
from datetime import UTC, datetime

import pytest
from httpx import ASGITransport, AsyncClient
from ingestion.embeddings.cache import Cache
from ingestion.openfoodfacts.storage import digest, fingerprint
from PIL import Image

from app.embeddings.schema import QueryError, QueryInput
from app.embeddings.service import QueryEmbeddingService, QuerySettings
from app.main import create_app


class Provider:
    def __init__(self):
        self.calls = 0
        self.contents = []
        self.utcnow = lambda: datetime(2030, 1, 1, tzinfo=UTC)

    def persist_cooldown(self):
        pass

    def close(self):
        pass

    def embed_contents(self, contents):
        self.calls += 1
        self.contents = contents
        return [[1.0] + [0.0] * 1535 for _ in contents]


def image_input(format="PNG", mime="image/png"):
    buffer = io.BytesIO()
    Image.new("RGB", (64, 64), "red").save(buffer, format=format)
    return {"mime_type": mime, "data_base64": base64.b64encode(buffer.getvalue()).decode()}


@pytest.fixture
def service(tmp_path):
    value = QueryEmbeddingService(QuerySettings(_env_file=None), tmp_path, Provider())
    yield value
    value.close()


@pytest.mark.parametrize(
    "body,modalities",
    [
        ({"text": "  chocolate\n biscuits "}, ["text"]),
        ({"image": image_input()}, ["image"]),
        ({"text": "Find similar products", "image": image_input()}, ["text", "image"]),
    ],
)
def test_multimodal_query_shapes_are_cached(service, body, modalities):
    query = QueryInput.model_validate(body)
    first = service.embed(query)
    assert [v.modality for v in first.vectors] == modalities
    assert first.provider_calls == 1
    assert all(len(v.values) == 1536 for v in first.vectors)
    second = service.embed(query)
    assert second.provider_calls == 0
    assert all(v.origin == "query_cache" for v in second.vectors)
    if "text" in body:
        assert service.provider.contents[0]["parts"][0]["text"].startswith(
            "task: search result | query:"
        )


@pytest.mark.parametrize(
    "image",
    [
        {"mime_type": "image/jpeg", "data_base64": "!!!!"},
        {"mime_type": "image/png", "data_base64": base64.b64encode(b"corrupt").decode()},
        image_input("JPEG", "image/png"),
    ],
)
def test_corrupt_or_mislabeled_images_fail_before_provider(service, image):
    with pytest.raises(QueryError) as caught:
        service.embed(QueryInput(image=image))
    assert caught.value.code == "INVALID_IMAGE"
    assert service.provider.calls == 0


def test_catalog_image_cache_is_reused_without_generation_or_mutation(service, tmp_path):
    import hashlib

    image = image_input()
    raw = base64.b64decode(image["data_base64"])
    contract = {
        "product_id": "OFF_00000758",
        "modality": "image",
        "model": "gemini-embedding-2",
        "dimension": 1536,
        "preprocessing": "gemini2-document-image-v1",
        "source_sha256": hashlib.sha256(raw).hexdigest(),
    }
    job = {**contract, "cache_key": fingerprint(contract)}
    path = tmp_path / "embeddings/embedding_cache.sqlite3"
    cache = Cache(path)
    cache.save_vectors([job], [[1.0] + [0.0] * 1535])
    cache.close()
    before = digest(path)
    result = service.embed(QueryInput(image=image))
    assert result.provider_calls == 0
    assert result.vectors[0].origin == "catalog_image_cache"
    assert digest(path) == before


def test_cooldown_blocks_entire_combined_query_without_dropping_question(service, tmp_path):
    request = QueryInput(image=image_input())
    service.embed(request)  # Isolated fixture provider creates query-cache image vector.
    path = tmp_path / "reports/embedding_generation.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps(
            {
                "model": "gemini-embedding-2",
                "progress": {"errors": [{"retry_not_before": "2099-01-01T00:00:00Z"}]},
            }
        )
    )
    calls = service.provider.calls
    with pytest.raises(QueryError) as caught:
        service.embed(QueryInput(text="Which are discounted?", image=image_input()))
    assert caught.value.status == 429
    assert service.provider.calls == calls
    assert service.embed(request).provider_calls == 0


def test_provider_disable_switch_is_provider_free(tmp_path):
    service = QueryEmbeddingService(
        QuerySettings(_env_file=None, query_embedding_allow_provider=False), tmp_path, Provider()
    )
    with pytest.raises(QueryError) as caught:
        service.embed(QueryInput(text="new query"))
    assert caught.value.code == "QUERY_EMBEDDING_DISABLED"
    assert service.provider.calls == 0


async def call(app, body):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.post("/embeddings/query", json=body)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"text": " "},
        {"text": "x" * 4001},
        {"image": {"mime_type": "image/webp", "data_base64": "AAAA"}},
        {"text": "hi", "unexpected": True},
    ],
)
def test_fastapi_invalid_queries_are_redacted(service, body):
    response = asyncio.run(call(create_app(service), body))
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_QUERY"
    assert "data_base64" not in response.text
    assert service.provider.calls == 0


def test_fastapi_returns_typed_success_and_safe_failure(service, tmp_path):
    app = create_app(service)
    response = asyncio.run(call(app, {"text": "chips"}))
    assert response.status_code == 200
    assert response.json()["vectors"][0]["modality"] == "text"
    path = tmp_path / "reports/embedding_generation.json"
    path.parent.mkdir()
    path.write_text(
        json.dumps(
            {
                "model": "gemini-embedding-2",
                "progress": {"errors": [{"retry_not_before": "2099-01-01T00:00:00Z"}]},
            }
        )
    )
    blocked = asyncio.run(call(app, {"text": "uncached"}))
    assert blocked.status_code == 429 and int(blocked.headers["retry-after"]) > 0
    assert blocked.json()["error"]["code"] == "EMBEDDING_COOLDOWN"
