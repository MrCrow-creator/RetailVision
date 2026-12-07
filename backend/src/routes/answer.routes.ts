import { Router } from "express";
import { LlmError } from "../answer/llm.js";
import type { AnswerResponse } from "../answer/schemas.js";
import { RetrievalError } from "../retrieval/errors.js";
import { requestSchema, type RetrievalRequest } from "../retrieval/schemas.js";

export interface AnswerApi {
  answer(request: RetrievalRequest): Promise<AnswerResponse>;
}

export function createAnswerRouter(service: AnswerApi): Router {
  const router = Router();
  router.post("/", async (request, response, next) => {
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
      response.status(200).json(await service.answer(parsed.data));
    } catch (error) {
      if (error instanceof LlmError || error instanceof RetrievalError) {
        const retrySeconds =
          error instanceof LlmError
            ? error.retryAfterSeconds
            : error.retryNotBefore && Number.isFinite(Date.parse(error.retryNotBefore))
              ? Math.max(1, Math.ceil((Date.parse(error.retryNotBefore) - Date.now()) / 1000))
              : undefined;
        if (retrySeconds !== undefined) {
          response.setHeader("Retry-After", String(retrySeconds));
        }
        response.status(error.status).json({
          status: "error",
          error: {
            code: error.code,
            message: error.message,
            ...(error instanceof RetrievalError && error.retryNotBefore
              ? { retry_not_before: error.retryNotBefore }
              : {}),
          },
        });
        request.log.warn({ code: error.code }, "Answer request failed");
        return;
      }
      next(error);
    }
  });
  return router;
}
