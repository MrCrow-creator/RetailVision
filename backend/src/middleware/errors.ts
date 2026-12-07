import type { ErrorRequestHandler, RequestHandler } from "express";

export const notFoundHandler: RequestHandler = (request, response) => {
  response.status(404).json({
    status: "error",
    error: {
      code: "NOT_FOUND",
      message: `No route is registered for ${request.method} ${request.path}.`,
    },
  });
};

export const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
  if (error?.type === "entity.too.large") {
    response.status(413).json({
      status: "error",
      error: { code: "PAYLOAD_TOO_LARGE", message: "Request exceeds 8 MiB." },
    });
    return;
  }
  if (error?.type === "entity.parse.failed") {
    response.status(400).json({
      status: "error",
      error: { code: "INVALID_JSON", message: "Request body must be valid JSON." },
    });
    return;
  }
  request.log.error({ err: error }, "Unhandled request error");
  response.status(500).json({
    status: "error",
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected server error occurred.",
    },
  });
};
