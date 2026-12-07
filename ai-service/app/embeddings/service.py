import base64
import binascii
import hashlib
import io
import json
import threading
import unicodedata

from ingestion.databases.embeddings import PREPROCESSING_VERSION
from ingestion.embeddings.cache import Cache
from ingestion.embeddings.config import EmbeddingSettings
from ingestion.embeddings.cooldown import load_cooldown, retry_time
from ingestion.embeddings.provider import Gemini, ProviderError
from ingestion.openfoodfacts.images import verify_image
from ingestion.openfoodfacts.pipeline import single_run
from ingestion.openfoodfacts.storage import fingerprint
from PIL import Image
from pydantic import Field

from .cache import QueryCache
from .schema import MAX_IMAGE_BYTES, QueryEmbeddingResponse, QueryError, QueryInput, QueryVector

QUERY_VERSION = "query-search-result-image-v1"


class QuerySettings(EmbeddingSettings):
    query_embedding_allow_provider: bool = True
    query_embedding_timeout_seconds: int = Field(default=20, ge=1, le=30)
    query_embedding_max_retries: int = Field(default=1, ge=0, le=1)
    query_embedding_max_retry_wait_seconds: int = Field(default=5, ge=1, le=10)


def inputs(request: QueryInput, settings):
    result = []
    if request.text is not None:
        text = " ".join(unicodedata.normalize("NFC", request.text).split())
        content = {"parts": [{"text": f"task: search result | query: {text}"}]}
        result.append(("text", fingerprint(content), content))
    if request.image:
        try:
            raw = base64.b64decode(request.image.data_base64, validate=True)
            if len(raw) > MAX_IMAGE_BYTES:
                raise ValueError("Image too large")
            extension = verify_image(raw)
            mime = {".jpg": "image/jpeg", ".png": "image/png"}.get(extension)
            if mime != request.image.mime_type:
                raise ValueError("Image format and declared MIME type disagree")
            with Image.open(io.BytesIO(raw)) as image:
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Animated images unsupported")
        except (
            ValueError,
            OSError,
            binascii.Error,
            Image.DecompressionBombError,
            Image.DecompressionBombWarning,
        ):
            raise QueryError(
                422, "INVALID_IMAGE", "Provide a readable, single-frame JPEG or PNG up to 5 MiB."
            ) from None
        content = {
            "parts": [{"inlineData": {"mimeType": mime, "data": base64.b64encode(raw).decode()}}]
        }
        result.append(("image", hashlib.sha256(raw).hexdigest(), content))
    return [
        {
            "modality": modality,
            "source_sha256": checksum,
            "content": content,
            "cache_key": fingerprint(
                {
                    "modality": modality,
                    "source_sha256": checksum,
                    "model": settings.gemini_embedding_model,
                    "dimension": settings.embedding_dimension,
                    "version": QUERY_VERSION,
                }
            ),
        }
        for modality, checksum, content in result
    ]


class QueryEmbeddingService:
    def __init__(self, settings: EmbeddingSettings, data_dir, provider=None):
        self.settings, self.data_dir = settings, data_dir
        query_settings = settings.model_copy(
            update={
                "embedding_timeout_seconds": getattr(
                    settings, "query_embedding_timeout_seconds", 20
                ),
                "embedding_max_retries": getattr(settings, "query_embedding_max_retries", 1),
                "embedding_max_retry_wait_seconds": getattr(
                    settings, "query_embedding_max_retry_wait_seconds", 5
                ),
            }
        )
        self.provider = provider or Gemini(query_settings, data_dir)
        self.cache = QueryCache(data_dir / "embeddings/query_cache.sqlite3")
        self.lock = threading.Lock()

    def close(self):
        self.provider.close()

    def catalog_image(self, checksum):
        cache = Cache(self.data_dir / "embeddings/embedding_cache.sqlite3", read_only=True)
        try:
            if not cache.connection:
                return None
            rows = cache.connection.execute(
                """SELECT cache_key,contract_json FROM embedding_jobs
                WHERE vector_json IS NOT NULL AND json_extract(contract_json,'$.modality')='image'
                AND json_extract(contract_json,'$.source_sha256')=?
                AND json_extract(contract_json,'$.model')=?
                AND json_extract(contract_json,'$.dimension')=?
                AND json_extract(contract_json,'$.preprocessing')=? ORDER BY cache_key""",
                (
                    checksum,
                    self.settings.gemini_embedding_model,
                    self.settings.embedding_dimension,
                    PREPROCESSING_VERSION,
                ),
            )
            for row in rows:
                job = {**json.loads(row["contract_json"]), "cache_key": row["cache_key"]}
                stored = cache.get(job)
                if stored and stored["vector"]:
                    return stored["vector"]
            return None
        finally:
            cache.close()

    def embed(self, request: QueryInput) -> QueryEmbeddingResponse:
        prepared = inputs(request, self.settings)
        with self.lock:
            vectors, pending = {}, []
            before = self.provider.calls
            for item in prepared:
                vector = self.cache.get(item["cache_key"], self.settings.embedding_dimension)
                origin = "query_cache"
                if vector is None and item["modality"] == "image":
                    vector = self.catalog_image(item["source_sha256"])
                    origin = "catalog_image_cache"
                if vector is None:
                    pending.append(item)
                else:
                    vectors[item["modality"]] = QueryVector(
                        modality=item["modality"],
                        values=vector,
                        cache_key=item["cache_key"],
                        origin=origin,
                    )
            if pending:
                saved = load_cooldown(self.data_dir, self.settings.gemini_embedding_model)
                if saved and retry_time(saved["retry_not_before"]) > self.provider.utcnow():
                    raise QueryError(
                        429,
                        "EMBEDDING_COOLDOWN",
                        "Fresh query embeddings are paused by Gemini quota.",
                        saved["retry_not_before"],
                    )
                if not getattr(self.settings, "query_embedding_allow_provider", True):
                    raise QueryError(
                        503,
                        "QUERY_EMBEDDING_DISABLED",
                        "Provider calls are disabled; use cached inputs or a product reference.",
                    )
                try:
                    with single_run(self.data_dir):
                        self.provider.persist_cooldown()
                        generated = self.provider.embed_contents(
                            [item["content"] for item in pending]
                        )
                        self.cache.save(
                            [
                                (item["cache_key"], vector)
                                for item, vector in zip(pending, generated, strict=True)
                            ]
                        )
                except ProviderError as error:
                    if str(error) in {
                        "gemini_cooldown_active",
                        "gemini_retry_after_deferred",
                        "gemini_http_429",
                    }:
                        raise QueryError(
                            429,
                            "EMBEDDING_COOLDOWN",
                            "Gemini quota is temporarily unavailable.",
                            error.details.get("retry_not_before"),
                        ) from None
                    raise QueryError(
                        503,
                        "QUERY_EMBEDDING_UNAVAILABLE",
                        "The query embedding provider is unavailable.",
                    ) from None
                except ValueError:
                    raise QueryError(
                        503,
                        "QUERY_EMBEDDING_BUSY",
                        "Embedding generation is busy or its cache requires validation.",
                    ) from None
                for item, vector in zip(pending, generated, strict=True):
                    vectors[item["modality"]] = QueryVector(
                        modality=item["modality"],
                        values=vector,
                        cache_key=item["cache_key"],
                        origin="gemini",
                    )
            return QueryEmbeddingResponse(
                model=self.settings.gemini_embedding_model,
                dimension=self.settings.embedding_dimension,
                vectors=[vectors[item["modality"]] for item in prepared],
                provider_calls=self.provider.calls - before,
            )
