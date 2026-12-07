import { RetrievalError } from "./errors.js";

export async function jsonRequest(
  fetchImpl: typeof fetch,
  url: string,
  timeout: number,
  init: RequestInit,
  service: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeout) });
    const body: unknown = await response.json();
    if (!response.ok) {
      if (service === "QUERY_EMBEDDING" && body && typeof body === "object" && "error" in body) {
        const error = (body as { error: Record<string, unknown> }).error;
        if (response.status === 429 && error.code === "EMBEDDING_COOLDOWN") {
          throw new RetrievalError(
            429,
            "EMBEDDING_COOLDOWN",
            "Fresh query embeddings are paused by Gemini quota.",
            typeof error.retry_not_before === "string" ? error.retry_not_before : undefined,
          );
        }
        if (response.status === 422)
          throw new RetrievalError(
            422,
            "INVALID_IMAGE",
            "The AI service rejected the query image or input.",
          );
        if (
          typeof error.code === "string" &&
          typeof error.message === "string" &&
          [
            "QUERY_EMBEDDING_BUSY",
            "QUERY_EMBEDDING_UNAVAILABLE",
            "QUERY_EMBEDDING_DISABLED",
          ].includes(error.code)
        ) {
          throw new RetrievalError(response.status, error.code, error.message);
        }
      }
      throw new RetrievalError(503, `${service}_UNAVAILABLE`, `${service} service is unavailable.`);
    }
    return body;
  } catch (error) {
    if (error instanceof RetrievalError) throw error;
    throw new RetrievalError(
      503,
      `${service}_UNAVAILABLE`,
      `${service} request failed or timed out.`,
    );
  }
}
