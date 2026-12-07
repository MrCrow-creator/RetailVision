from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_IMAGE_BYTES = 5_242_880
MAX_BASE64_LENGTH = 4 * ((MAX_IMAGE_BYTES + 2) // 3)


class ImageInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    mime_type: Literal["image/jpeg", "image/png"]
    data_base64: str = Field(min_length=1, max_length=MAX_BASE64_LENGTH)


class QueryInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    text: str | None = Field(default=None, min_length=1, max_length=4000)
    image: ImageInput | None = None

    @field_validator("text")
    @classmethod
    def not_blank(cls, value):
        if value is not None and not value.strip():
            raise ValueError("Text must not be blank")
        return value

    @model_validator(mode="after")
    def input_required(self):
        if self.text is None and self.image is None:
            raise ValueError("Provide text, image, or both")
        return self


class QueryVector(BaseModel):
    modality: Literal["text", "image"]
    values: list[float]
    cache_key: str
    origin: Literal["query_cache", "catalog_image_cache", "gemini"]


class QueryEmbeddingResponse(BaseModel):
    model: str
    dimension: int
    vectors: list[QueryVector]
    provider_calls: int


class QueryError(Exception):
    def __init__(self, status: int, code: str, message: str, retry_not_before: str | None = None):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
        self.retry_not_before = retry_not_before
