import math
from datetime import UTC, datetime

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from ingestion.openfoodfacts.config import Settings as PipelineSettings

from app.embeddings.schema import QueryEmbeddingResponse, QueryError, QueryInput
from app.embeddings.service import QueryEmbeddingService, QuerySettings

router = APIRouter(tags=["Query embeddings"])


@router.post("/embeddings/query", response_model=QueryEmbeddingResponse)
def query_embeddings(body: QueryInput, request: Request):
    try:
        if getattr(request.app.state, "query_embedder", None) is None:
            with request.app.state.query_embedder_lock:
                if getattr(request.app.state, "query_embedder", None) is None:
                    request.app.state.query_embedder = QueryEmbeddingService(
                        QuerySettings(), PipelineSettings().data_dir
                    )
        return request.app.state.query_embedder.embed(body)
    except QueryError as error:
        headers = {}
        if error.retry_not_before:
            remaining = (
                datetime.fromisoformat(error.retry_not_before) - datetime.now(UTC)
            ).total_seconds()
            headers["Retry-After"] = str(max(1, math.ceil(remaining)))
        return JSONResponse(
            status_code=error.status,
            headers=headers,
            content={
                "status": "error",
                "error": {
                    "code": error.code,
                    "message": error.message,
                    "retry_not_before": error.retry_not_before,
                },
            },
        )
    except Exception:
        return JSONResponse(
            status_code=503,
            content={
                "status": "error",
                "error": {
                    "code": "QUERY_EMBEDDING_UNAVAILABLE",
                    "message": "Query embedding/cache validation failed.",
                },
            },
        )
