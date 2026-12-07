import base64
import hashlib
import json
import math
import re
import time
from datetime import UTC, datetime, timedelta

import httpx

from ..openfoodfacts.network import retry_delay
from .cooldown import load_cooldown, retry_time, save_cooldown
from .models import vector_values

BASE_URL = "https://generativelanguage.googleapis.com/v1beta"


class ProviderError(Exception):
    """Safe error codes only; never include HTTP bodies, API keys or request contents."""

    def __init__(self, code, *, details=None):
        super().__init__(code)
        self.details = details or {}


class Gemini:
    def __init__(
        self,
        settings,
        data_dir,
        *,
        transport=None,
        sleep=time.sleep,
        clock=time.monotonic,
        utcnow=None,
    ):
        self.settings, self.data_dir = settings, data_dir
        self.sleep, self.clock = sleep, clock
        self.utcnow = utcnow or (lambda: datetime.now(UTC))
        self.cooldown = load_cooldown(data_dir, settings.gemini_embedding_model)
        self.next_request = 0.0
        self.checked = False
        self.calls = 0
        self.embedding_calls = 0
        self.retries = 0
        self.reported_tokens = 0
        self.client = httpx.Client(
            base_url=BASE_URL,
            transport=transport,
            headers={"x-goog-api-key": settings.gemini_api_key.get_secret_value()},
            timeout=settings.embedding_timeout_seconds,
            follow_redirects=False,
        )

    def close(self):
        self.client.close()

    def persist_cooldown(self):
        if self.cooldown:
            self.cooldown = save_cooldown(self.data_dir, self.cooldown)

    def defer(self, code, details):
        if details.get("retry_not_before"):
            self.cooldown = save_cooldown(
                self.data_dir,
                {
                    "model": self.settings.gemini_embedding_model,
                    "retry_not_before": details["retry_not_before"],
                },
            )
            details["retry_not_before"] = self.cooldown["retry_not_before"]
        raise ProviderError(code, details=details)

    def request(self, method, path, body=None):
        # Includes model metadata GETs: no Gemini network calls during a saved cooldown.
        self.cooldown = load_cooldown(self.data_dir, self.settings.gemini_embedding_model)
        if self.cooldown:
            remaining = (
                retry_time(self.cooldown["retry_not_before"]) - self.utcnow()
            ).total_seconds()
            if remaining > 0:
                self.persist_cooldown()
                raise ProviderError(
                    "gemini_cooldown_active",
                    details={
                        "retry_not_before": self.cooldown["retry_not_before"],
                        "retry_wait_seconds": math.ceil(remaining),
                    },
                )
        if not self.settings.gemini_api_key.get_secret_value().strip():
            raise ProviderError("gemini_api_key_missing")
        for attempt in range(self.settings.embedding_max_retries + 1):
            self.sleep(max(0, self.next_request - self.clock()))
            self.next_request = self.clock() + 60 / self.settings.embedding_requests_per_minute
            self.calls += 1
            if path.endswith(":batchEmbedContents"):
                self.embedding_calls += 1
            try:
                response = self.client.request(method, path, json=body)
                if response.is_success:
                    try:
                        return response.json()
                    except ValueError:
                        raise ProviderError("invalid_provider_json") from None
                code = f"gemini_http_{response.status_code}"
                if response.status_code not in {408, 429, 500, 502, 503, 504}:
                    raise ProviderError(code)
                wait = retry_delay(response.headers.get("Retry-After"), attempt)
                quotas = []
                # Google's google.rpc.RetryInfo sometimes supplies delay in JSON instead.
                try:
                    for detail in response.json().get("error", {}).get("details", []):
                        if detail.get("@type", "").endswith("RetryInfo"):
                            wait = max(wait, float(detail["retryDelay"].removesuffix("s")))
                        elif detail.get("@type", "").endswith("QuotaFailure"):
                            for violation in detail.get("violations", []):
                                quota_id = violation.get("quotaId", "")
                                metric = violation.get("quotaMetric", "")
                                value = str(violation.get("quotaValue", ""))
                                secret = self.settings.gemini_api_key.get_secret_value()
                                if (
                                    isinstance(quota_id, str)
                                    and isinstance(metric, str)
                                    and re.fullmatch(r"[A-Za-z0-9_-]{1,160}", quota_id)
                                    and re.fullmatch(
                                        r"generativelanguage\.googleapis\.com/[A-Za-z0-9_/-]{1,160}",
                                        metric,
                                    )
                                    and secret not in quota_id
                                    and secret not in metric
                                ):
                                    quota = {"quota_id": quota_id, "quota_metric": metric}
                                    if value.isdigit() and len(value) <= 12:
                                        quota["quota_value"] = int(value)
                                    quotas.append(quota)
                except (ValueError, TypeError, KeyError):
                    pass
                if not math.isfinite(wait):
                    raise ProviderError("invalid_provider_retry_delay")
                details = {"http_status": response.status_code, "retry_wait_seconds": wait}
                if wait <= 31_536_000:
                    details["retry_not_before"] = (
                        self.utcnow() + timedelta(seconds=wait)
                    ).isoformat()
                if quotas:
                    details["quota_limits"] = quotas
            except httpx.TransportError:
                code, wait = "gemini_transport_error", retry_delay(None, attempt)
                details = {}
            if attempt == self.settings.embedding_max_retries:
                self.defer(code, details)
            if wait > self.settings.embedding_max_retry_wait_seconds:
                self.defer("gemini_retry_after_deferred", details)
            self.retries += 1
            self.sleep(wait)
        raise ProviderError("gemini_retry_limit")

    def verify_model(self):
        if self.checked:
            return
        result = self.request("GET", f"/models/{self.settings.gemini_embedding_model}")
        if result.get(
            "name"
        ) != f"models/{self.settings.gemini_embedding_model}" or "embedContent" not in result.get(
            "supportedGenerationMethods", []
        ):
            raise ProviderError("gemini_model_contract_mismatch")
        self.checked = True

    def content(self, job):
        if job["modality"] == "text":
            text = job["text"]
            if hashlib.sha256(text.encode()).hexdigest() != job["source_sha256"]:
                raise ProviderError("text_checksum_mismatch")
            parts = [{"text": text}]
        else:
            path = (self.data_dir / job["image_path"]).resolve()
            if not path.is_relative_to(self.data_dir.resolve()) or path.stat().st_size > 5_242_880:
                raise ProviderError("invalid_image_path_or_size")
            content = path.read_bytes()
            if hashlib.sha256(content).hexdigest() != job["source_sha256"]:
                raise ProviderError("image_checksum_mismatch")
            if job["mime_type"] not in {"image/jpeg", "image/png"}:
                raise ProviderError("unsupported_image_format")
            parts = [
                {
                    "inlineData": {
                        "mimeType": job["mime_type"],
                        "data": base64.b64encode(content).decode("ascii"),
                    }
                }
            ]
        return {"parts": parts}

    def embed(self, jobs):
        if not 1 <= len(jobs) <= self.settings.embedding_batch_size:
            raise ProviderError("invalid_batch_size")
        if sum(job["modality"] == "image" for job in jobs) > 6:
            raise ProviderError("image_batch_limit_exceeded")
        if any(
            j["model"] != self.settings.gemini_embedding_model
            or j["dimension"] != self.settings.embedding_dimension
            for j in jobs
        ):
            raise ProviderError("job_model_dimension_mismatch")
        return self.embed_contents([self.content(job) for job in jobs])

    def embed_contents(self, contents):
        """Shared wire contract for offline products and independently cached live queries."""
        if not 1 <= len(contents) <= self.settings.embedding_batch_size:
            raise ProviderError("invalid_batch_size")
        if sum("inlineData" in part for content in contents for part in content["parts"]) > 6:
            raise ProviderError("image_batch_limit_exceeded")
        body = {
            "requests": [
                {
                    "model": f"models/{self.settings.gemini_embedding_model}",
                    "content": content,
                    # Current REST contract: reject over-limit input rather than silently truncate.
                    "embedContentConfig": {
                        "outputDimensionality": self.settings.embedding_dimension,
                        "autoTruncate": False,
                    },
                }
                for content in contents
            ]
        }
        if len(json.dumps(body).encode()) > self.settings.embedding_max_request_bytes:
            raise ProviderError("batch_request_too_large")
        self.verify_model()
        result = self.request(
            "POST", f"/models/{self.settings.gemini_embedding_model}:batchEmbedContents", body
        )
        embeddings = result.get("embeddings")
        if not isinstance(embeddings, list) or len(embeddings) != len(contents):
            raise ProviderError("embedding_response_count_mismatch")
        try:
            vectors = [
                vector_values(item["values"], self.settings.embedding_dimension, normalize=True)
                for item in embeddings
            ]
        except (KeyError, TypeError, ValueError):
            raise ProviderError("invalid_embedding_vector") from None
        tokens = (result.get("usageMetadata") or {}).get("promptTokenCount", 0)
        if isinstance(tokens, int) and not isinstance(tokens, bool) and tokens >= 0:
            self.reported_tokens += tokens
        return vectors
