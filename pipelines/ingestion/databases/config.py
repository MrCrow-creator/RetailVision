from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from ..openfoodfacts.config import ROOT


class DatabaseSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(ROOT / ".env", ROOT / ".env.database"),
        extra="ignore",
        hide_input_in_errors=True,
    )
    postgres_url: SecretStr = SecretStr("")
    neo4j_uri: str = "bolt://127.0.0.1:7687"
    neo4j_username: str = "neo4j"
    neo4j_password: SecretStr = SecretStr("")
    neo4j_database: str = "neo4j"
    qdrant_url: str = "http://127.0.0.1:6333"
    qdrant_api_key: SecretStr = SecretStr("")
    qdrant_collection: str = Field(
        default="retailvision_products", pattern=r"^[a-z][a-z0-9_]{0,62}$"
    )
    gemini_embedding_model: str = "gemini-embedding-2"
    embedding_dimension: int = Field(default=1536, ge=128, le=3072)
    db_timeout_seconds: int = Field(default=30, ge=1, le=120)

    @field_validator("gemini_embedding_model", mode="before")
    @classmethod
    def documented_model(cls, value):
        value = value or "gemini-embedding-2"
        if value != "gemini-embedding-2":
            raise ValueError("Only the documented stable Gemini Embedding 2 contract is supported")
        return value
