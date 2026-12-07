import copy
import hashlib
import json
from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from ingestion.databases.embeddings import payload, point_id
from ingestion.embeddings.cache import Cache
from ingestion.embeddings.config import EmbeddingSettings
from ingestion.embeddings.cooldown import load_cooldown
from ingestion.embeddings.models import batches, marker, vector_values
from ingestion.embeddings.provider import Gemini, ProviderError
from ingestion.embeddings.sink import VectorSink
from ingestion.embeddings.worker import process
from ingestion.openfoodfacts.storage import digest, fingerprint


def unit_vector(dimension=1536, index=0):
    return [1.0 if i == index else 0.0 for i in range(dimension)]


@pytest.fixture
def settings():
    return EmbeddingSettings(
        _env_file=None, gemini_api_key="fixture-key-not-real", embedding_max_retries=2
    )


@pytest.fixture
def jobs(tmp_path):
    Image.new("RGB", (64, 64)).save(tmp_path / "image.png")
    result = []
    for modality in ("text", "image"):
        text = "title: Test food | text: Test ingredients"
        contract = {
            "product_id": "OFF_00000758",
            "modality": modality,
            "source_sha256": hashlib.sha256(text.encode()).hexdigest()
            if modality == "text"
            else digest(tmp_path / "image.png"),
            "model": "gemini-embedding-2",
            "dimension": 1536,
            "preprocessing": "fixture-v1",
        }
        content = (
            {"text": text}
            if modality == "text"
            else {"image_path": "image.png", "mime_type": "image/png"}
        )
        result.append(
            {
                **contract,
                **content,
                "cache_key": fingerprint(contract),
                "point_id": point_id(contract["product_id"]),
                "vector_name": modality,
            }
        )
    return result


class FakeProvider:
    def __init__(self):
        self.calls = 0

    def embed(self, jobs):
        self.calls += 1
        return [unit_vector(index=0 if j["modality"] == "text" else 1) for j in jobs]


class FakeSink:
    def __init__(self, jobs):
        self.points = {
            j["point_id"]: {"id": j["point_id"], "payload": {}, "vector": {}} for j in jobs
        }
        self.fail_upload = False
        self.uploads = 0

    def setup(self):
        pass

    def fetch(self, jobs):
        return copy.deepcopy(self.points)

    def upload(self, jobs, cache):
        self.uploads += 1
        if self.fail_upload:
            raise ValueError("Simulated Qdrant outage")
        for job in jobs:
            point = self.points[job["point_id"]]
            point["vector"][job["modality"]] = cache.get(job)["vector"]
            point["payload"][marker(job)] = job["cache_key"]
        cache.status(jobs, "uploaded")


def test_resume_never_regenerates_cached_or_uploaded_vectors(jobs, tmp_path):
    path = tmp_path / "cache.sqlite3"
    cache, provider, sink = Cache(path), FakeProvider(), FakeSink(jobs)
    sink.fail_upload = True
    first = process(jobs, cache, provider, sink)
    assert first["generated"] == 2 and not first["complete"]
    assert cache.get(jobs[0])["vector"] is not None
    cache.close()
    cache = Cache(path)  # Simulate a new process after the outage.
    try:
        sink.fail_upload = False
        assert process(jobs, cache, provider, sink)["complete"]
        assert provider.calls == 1
        assert process(jobs, cache, provider, sink)["skipped_ready"] == 2
        assert provider.calls == 1
    finally:
        cache.close()


def test_remote_provenance_recovers_lost_cache_without_provider(jobs, tmp_path):
    provider, sink = FakeProvider(), FakeSink(jobs)
    cache = Cache(tmp_path / "first.sqlite3")
    assert process(jobs, cache, provider, sink)["complete"]
    cache.close()
    recovered = Cache(tmp_path / "recovered.sqlite3")
    try:
        result = process(jobs, recovered, provider, sink)
        assert result["remote_recovered"] == 2
        assert provider.calls == 1
    finally:
        recovered.close()


def test_validation_is_read_only_and_detects_missing_remote(jobs, tmp_path):
    path = tmp_path / "cache.sqlite3"
    cache, provider, sink = Cache(path), FakeProvider(), FakeSink(jobs)
    process(jobs, cache, provider, sink)
    cache.close()
    cache = Cache(path, read_only=True)
    try:
        before = digest(path)
        assert process(jobs, cache, provider, sink, validate_only=True)["complete"]
        assert digest(path) == before
        sink.points[jobs[0]["point_id"]]["vector"].pop("text")
        assert not process(jobs, cache, provider, sink, validate_only=True)["complete"]
        assert provider.calls == 1
    finally:
        cache.close()


def test_unknown_existing_vector_is_never_overwritten(jobs, tmp_path):
    cache, provider, sink = Cache(tmp_path / "cache.sqlite3"), FakeProvider(), FakeSink(jobs)
    sink.points[jobs[0]["point_id"]]["vector"]["text"] = unit_vector(index=5)
    try:
        assert not process(jobs, cache, provider, sink)["complete"]
        assert provider.calls == sink.uploads == 0
        assert sink.points[jobs[0]["point_id"]]["vector"]["text"][5] == 1
    finally:
        cache.close()


def test_bad_cache_checksum_blocks_regeneration(jobs, tmp_path):
    cache, provider, sink = Cache(tmp_path / "cache.sqlite3"), FakeProvider(), FakeSink(jobs)
    cache.save_vectors(jobs, [unit_vector(), unit_vector(index=1)])
    cache.connection.execute("UPDATE embedding_jobs SET vector_sha256='tampered'")
    cache.connection.commit()
    try:
        assert not process(jobs, cache, provider, sink)["complete"]
        assert provider.calls == 0
    finally:
        cache.close()


@pytest.mark.parametrize(
    "value",
    [[0.0] * 1536, [float("nan")] * 1536, [float("inf")] * 1536, [True] * 1536, [1.0] * 768],
)
def test_invalid_vectors_are_rejected(value):
    with pytest.raises(ValueError):
        vector_values(value, 1536)


def test_whole_batch_cache_commit_is_atomic(jobs, tmp_path):
    cache = Cache(tmp_path / "cache.sqlite3")
    try:
        with pytest.raises(ValueError):
            cache.save_vectors(jobs, [unit_vector(), [float("nan")] * 1536])
        assert cache.get(jobs[0]) is None
        assert cache.get(jobs[1]) is None
    finally:
        cache.close()


def test_failed_jobs_require_explicit_retry_but_cached_vectors_remain_usable(jobs, tmp_path):
    cache, provider, sink = Cache(tmp_path / "cache.sqlite3"), FakeProvider(), FakeSink(jobs)
    cache.status(jobs, "failed", "gemini_http_400")
    try:
        assert process(jobs, cache, provider, sink)["skipped_failed"] == 2
        assert provider.calls == 0
        assert process(jobs, cache, provider, sink, retry_failed=True)["complete"]
        assert provider.calls == 1
    finally:
        cache.close()


def test_cache_only_can_run_without_any_provider_call(jobs, tmp_path):
    cache, provider, sink = Cache(tmp_path / "cache.sqlite3"), FakeProvider(), FakeSink(jobs)
    try:
        result = process(jobs, cache, provider, sink, cache_only=True)
        assert result["pending"] == 2 and provider.calls == 0
    finally:
        cache.close()


def test_image_batch_limit_and_independent_contents(jobs):
    sequence = jobs * 25
    groups = list(batches(sequence, 32))
    assert [job for batch in groups for job in batch] == sequence
    assert all(sum(j["modality"] == "image" for j in batch) <= 6 for batch in groups)
    assert all(len(batch) <= 32 for batch in groups)


class Clock:
    def __init__(self):
        self.now, self.waits = 0.0, []

    def sleep(self, delay):
        self.waits.append(delay)
        self.now += delay


def mock_provider(settings, tmp_path, respond):
    clock = Clock()
    client = Gemini(
        settings,
        tmp_path,
        transport=httpx.MockTransport(respond),
        sleep=clock.sleep,
        clock=lambda: clock.now,
    )
    return client, clock


def model_response():
    return httpx.Response(
        200,
        json={
            "name": "models/gemini-embedding-2",
            "supportedGenerationMethods": ["embedContent"],
            "inputTokenLimit": 8192,
        },
    )


def test_provider_wire_contract_and_retry_after(jobs, settings, tmp_path):
    attempts = []

    def respond(request):
        assert request.url.path.startswith("/v1beta/models/")
        if request.method == "GET":
            return model_response()
        body = json.loads(request.content)
        attempts.append(body)
        assert len(body["requests"]) == 2
        for row in body["requests"]:
            assert row["embedContentConfig"] == {
                "outputDimensionality": 1536,
                "autoTruncate": False,
            }
            assert "taskType" not in row
            assert len(row["content"]["parts"]) == 1
        assert "text" in body["requests"][0]["content"]["parts"][0]
        assert "inlineData" in body["requests"][1]["content"]["parts"][0]
        if len(attempts) == 1:
            return httpx.Response(429, headers={"Retry-After": "7"})
        return httpx.Response(
            200,
            json={
                "embeddings": [{"values": unit_vector()} for _ in jobs],
                "usageMetadata": {"promptTokenCount": 400},
            },
        )

    client, clock = mock_provider(settings, tmp_path, respond)
    try:
        assert len(client.embed(jobs)) == 2
        assert client.retries == 1 and client.embedding_calls == 2
        assert 7 in clock.waits and client.reported_tokens == 400
    finally:
        client.close()


@pytest.mark.parametrize("status", [400, 401, 403])
def test_nonretryable_provider_errors_are_redacted(jobs, settings, tmp_path, status):
    def respond(request):
        return (
            model_response()
            if request.method == "GET"
            else httpx.Response(
                status, json={"error": {"message": "fixture-key-not-real is invalid"}}
            )
        )

    client, _ = mock_provider(settings, tmp_path, respond)
    try:
        with pytest.raises(ProviderError) as error:
            client.embed(jobs)
        assert str(error.value) == f"gemini_http_{status}"
        assert client.embedding_calls == 1
    finally:
        client.close()


def test_long_retry_after_defers_without_early_retry(jobs, settings, tmp_path):
    def respond(request):
        return (
            model_response()
            if request.method == "GET"
            else httpx.Response(429, headers={"Retry-After": "600"})
        )

    client, _ = mock_provider(settings, tmp_path, respond)
    try:
        with pytest.raises(ProviderError, match="retry_after_deferred") as caught:
            client.embed(jobs)
        assert client.embedding_calls == 1
        assert caught.value.details["retry_wait_seconds"] == 600
        assert caught.value.details["http_status"] == 429
        assert datetime.fromisoformat(caught.value.details["retry_not_before"]).tzinfo is not None
    finally:
        client.close()


def test_response_count_and_model_access_are_checked(jobs, settings, tmp_path):
    def respond(request):
        return (
            model_response()
            if request.method == "GET"
            else httpx.Response(200, json={"embeddings": []})
        )

    client, _ = mock_provider(settings, tmp_path, respond)
    try:
        with pytest.raises(ProviderError, match="response_count"):
            client.embed(jobs)
    finally:
        client.close()


def test_quota_diagnostics_exclude_messages_dimensions_and_credentials(jobs, settings, tmp_path):
    def respond(request):
        if request.method == "GET":
            return model_response()
        return httpx.Response(
            429,
            json={
                "error": {
                    "message": "fixture-key-not-real must never be logged",
                    "details": [
                        {
                            "@type": "type.googleapis.com/google.rpc.RetryInfo",
                            "retryDelay": "3600s",
                        },
                        {
                            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                            "violations": [
                                {
                                    "quotaId": "EmbedContentRequestsPerDayPerProjectPerModel",
                                    "quotaMetric": (
                                        "generativelanguage.googleapis.com/embed_content_requests"
                                    ),
                                    "quotaValue": "1000",
                                    "quotaDimensions": {"secret": "fixture-key-not-real"},
                                    "description": "fixture-key-not-real",
                                }
                            ],
                        },
                    ],
                }
            },
        )

    client, _ = mock_provider(settings, tmp_path, respond)
    try:
        with pytest.raises(ProviderError) as caught:
            client.embed(jobs)
        detail = caught.value.details
        assert detail["retry_wait_seconds"] == 3600
        assert detail["quota_limits"][0]["quota_value"] == 1000
        assert "fixture-key-not-real" not in json.dumps(detail)
        assert "quotaDimensions" not in json.dumps(detail)
        cache = Cache(tmp_path / "diagnostics.sqlite3")
        try:

            class FailingProvider:
                def embed(self, _jobs):
                    raise caught.value

            result = process(jobs, cache, FailingProvider(), FakeSink(jobs))
            assert result["errors"][0]["quota_limits"] == detail["quota_limits"]
            assert result["remaining"] == len(jobs)
        finally:
            cache.close()
    finally:
        client.close()


def test_qdrant_update_vectors_preserves_other_modality_and_payload(jobs, settings, tmp_path):
    product = SimpleNamespace(
        product_id=jobs[0]["product_id"],
        barcode="00000758",
        product_name="Test",
        brand_normalized=[],
        category_normalized=[],
        source="Open Food Facts",
        image_valid=True,
        image_path="image.png",
        nutrition_review_required=False,
    )
    sink = VectorSink(settings, SimpleNamespace(products=[product], snapshot_id="fixture"))
    point = {
        "id": jobs[0]["point_id"],
        "payload": payload(product, "fixture", settings),
        "vector": {"image": unit_vector(index=9)},
    }

    def respond(request):
        body = json.loads(request.content)
        if request.url.path.endswith("/vectors"):
            assert request.method == "PUT"
            for change in body["points"]:
                point["vector"].update(change["vector"])
            result = {"status": "completed"}
        elif request.url.path.endswith("/payload"):
            point["payload"].update(body["payload"])
            result = {"status": "completed"}
        else:
            result = [point]
        return httpx.Response(200, json={"result": result})

    sink.service.client.close()
    sink.service.client = httpx.Client(
        base_url="http://qdrant.test", transport=httpx.MockTransport(respond)
    )
    cache = Cache(tmp_path / "cache.sqlite3")
    try:
        cache.save_vectors([jobs[0]], [unit_vector()])
        sink.upload([jobs[0]], cache)
        assert point["vector"]["image"] == unit_vector(index=9)
        assert point["payload"]["product_id"] == "OFF_00000758"
        assert point["payload"][marker(jobs[0])] == jobs[0]["cache_key"]
        assert cache.get(jobs[0])["status"] == "uploaded"
    finally:
        cache.close()
        sink.close()


def test_saved_cooldown_blocks_all_provider_calls_across_restarts(settings, tmp_path):
    reports = tmp_path / "reports"
    reports.mkdir()
    original = {
        "model": settings.gemini_embedding_model,
        "progress": {"errors": [{"retry_not_before": "2026-12-08T07:59:59.640121+00:00"}]},
    }
    legacy = reports / "embedding_generation.json"
    legacy.write_text(json.dumps(original))
    before = legacy.read_bytes()

    def forbidden(request):
        pytest.fail("No Gemini call is permitted during cooldown, including model metadata GET")

    provider = Gemini(
        settings,
        tmp_path,
        transport=httpx.MockTransport(forbidden),
        utcnow=lambda: datetime(2026, 12, 7, 12, tzinfo=UTC),
    )
    try:
        provider.persist_cooldown()
        with pytest.raises(ProviderError, match="cooldown_active") as caught:
            provider.verify_model()
        assert provider.calls == provider.embedding_calls == 0
        assert caught.value.details["retry_not_before"] == "2026-12-08T08:00:00+00:00"
        assert legacy.read_bytes() == before
    finally:
        provider.close()
    # A subsequent progress report cannot erase the durable cooldown.
    legacy.write_text(
        json.dumps({"model": settings.gemini_embedding_model, "progress": {"errors": []}})
    )
    restarted = Gemini(
        settings,
        tmp_path,
        transport=httpx.MockTransport(forbidden),
        utcnow=lambda: datetime(2026, 12, 8, 7, 59, 59, tzinfo=UTC),
    )
    try:
        with pytest.raises(ProviderError, match="cooldown_active"):
            restarted.verify_model()
        assert restarted.calls == 0
    finally:
        restarted.close()
    allowed = Gemini(
        settings,
        tmp_path,
        transport=httpx.MockTransport(lambda _: model_response()),
        utcnow=lambda: datetime(2026, 12, 8, 8, tzinfo=UTC),
    )
    try:
        allowed.verify_model()
        assert allowed.calls == 1
    finally:
        allowed.close()


def test_invalid_persisted_cooldown_fails_closed(tmp_path, settings):
    directory = tmp_path / "embeddings"
    directory.mkdir()
    (directory / "provider_cooldown.json").write_text(
        json.dumps({"model": settings.gemini_embedding_model, "retry_not_before": "invalid"})
    )
    with pytest.raises(ValueError, match="cooldown timestamp"):
        load_cooldown(tmp_path, settings.gemini_embedding_model)


def test_cached_uploads_recover_before_a_mixed_batch_hits_cooldown(jobs, tmp_path):
    cache, sink = Cache(tmp_path / "cache.sqlite3"), FakeSink(jobs)

    class BlockedProvider:
        def embed(self, _jobs):
            raise ProviderError("gemini_cooldown_active")

    try:
        cache.save_vectors([jobs[0]], [unit_vector()])
        result = process(jobs, cache, BlockedProvider(), sink)
        assert result["uploaded"] == result["ready"] == 1
        assert result["generated"] == 0
        assert result["remaining"] == 1
        assert cache.get(jobs[0])["status"] == "uploaded"
    finally:
        cache.close()
