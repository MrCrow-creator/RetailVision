import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.api.routes.health import router as health_router
from app.api.routes.query_embeddings import router as embeddings_router


def create_app(query_embedder=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application):
        yield
        service = getattr(application.state, "query_embedder", None)
        if service is not None:
            service.close()

    application = FastAPI(
        title="RetailVision AI Service",
        description="RetailVision model boundary: cached, quota-aware multimodal query embeddings.",
        version="0.1.0",
        lifespan=lifespan,
    )
    application.state.query_embedder = query_embedder
    application.state.query_embedder_lock = threading.Lock()

    @application.exception_handler(RequestValidationError)
    async def invalid_request(_request, _error):
        return JSONResponse(
            status_code=422,
            content={
                "status": "error",
                "error": {
                    "code": "INVALID_QUERY",
                    "message": "Provide valid text and/or a JPEG/PNG base64 image.",
                },
            },
        )

    application.include_router(health_router)
    application.include_router(embeddings_router)
    return application


app = create_app()
