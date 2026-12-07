import { ApiError } from "../services/api";

export function answerErrorMessage(error: unknown): { code: string; message: string } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "LLM_NOT_CONFIGURED":
        return {
          code: error.code,
          message:
            "Answer generation is not configured on the server (missing provider credentials). Retrieval still works.",
        };
      case "LLM_RATE_LIMITED":
        return {
          code: error.code,
          message: "The answer provider rate limit was reached. Please wait and try again.",
        };
      case "LLM_TIMEOUT":
        return { code: error.code, message: "The answer provider timed out. Please try again." };
      case "EMBEDDING_COOLDOWN":
        return {
          code: error.code,
          message: `Fresh query embeddings are paused by provider quota${error.retryNotBefore ? ` until ${error.retryNotBefore}` : ""}. Catalog reference queries still work.`,
        };
      case "QUERY_EMBEDDING_BUSY":
        return {
          code: error.code,
          message:
            "Product embedding generation is running; fresh queries are temporarily paused. Try again shortly.",
        };
      case "REQUEST_TIMEOUT":
        return { code: error.code, message: "The request timed out. Please try again." };
      case "NETWORK_ERROR":
        return {
          code: error.code,
          message: "Could not reach the backend. Check that services are running.",
        };
      case "INVALID_QUERY":
      case "INVALID_IMAGE":
        return { code: error.code, message: error.message };
      default:
        return {
          code: error.code,
          message: "The answer service is temporarily unavailable. Please try again.",
        };
    }
  }
  return { code: "UNKNOWN", message: "An unexpected error occurred." };
}
