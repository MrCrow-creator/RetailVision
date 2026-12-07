from pydantic import Field, SecretStr

from ..databases.config import DatabaseSettings


class EmbeddingSettings(DatabaseSettings):
    gemini_api_key: SecretStr = SecretStr("")
    embedding_batch_size: int = Field(default=32, ge=1, le=100)
    embedding_requests_per_minute: int = Field(default=30, ge=1, le=300)
    embedding_max_retries: int = Field(default=3, ge=0, le=5)
    embedding_timeout_seconds: int = Field(default=60, ge=1, le=180)
    embedding_max_retry_wait_seconds: int = Field(default=120, ge=1, le=600)
    embedding_max_request_bytes: int = Field(default=8_388_608, ge=1024, le=10_485_760)
