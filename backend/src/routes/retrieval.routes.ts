import { Router } from "express";
import { RetrievalError } from "../retrieval/errors.js";
import { requestSchema } from "../retrieval/schemas.js";
import type { RetrievalApi } from "../retrieval/service.js";

export function createRetrievalRouter(service: RetrievalApi): Router {
  const router = Router();
  router.post("/", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const parsed = requestSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        status: "error",
        error: {
          code: "INVALID_QUERY",
          message:
            "Provide valid text, JPEG/PNG image, both, or a product reference with valid filters.",
        },
      });
      return;
    }
    try {
      response.status(200).json(await service.retrieve(parsed.data));
    } catch (error) {
      const safe =
        error instanceof RetrievalError
          ? error
          : new RetrievalError(
              503,
              "RETRIEVAL_UNAVAILABLE",
              "Retrieval failed validation or a dependency is unavailable.",
            );
      request.log.warn({ code: safe.code }, "Retrieval request failed");
      if (safe.retryNotBefore && Number.isFinite(Date.parse(safe.retryNotBefore))) {
        response.setHeader(
          "Retry-After",
          String(Math.max(1, Math.ceil((Date.parse(safe.retryNotBefore) - Date.now()) / 1000))),
        );
      }
      response.status(safe.status).json({
        status: "error",
        error: {
          code: safe.code,
          message: safe.message,
          ...(safe.retryNotBefore ? { retry_not_before: safe.retryNotBefore } : {}),
        },
      });
    }
  });
  return router;
}
