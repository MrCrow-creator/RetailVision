const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "/api/v1").replace(/\/$/, "");
const HEALTH_TIMEOUT_MS = 5000;

export interface HealthResponse {
  status: "ok";
  service: "backend";
  version: string;
  timestamp: string;
}

function isHealthResponse(value: unknown): value is HealthResponse {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    candidate.status === "ok" &&
    candidate.service === "backend" &&
    typeof candidate.version === "string" &&
    typeof candidate.timestamp === "string"
  );
}

export async function getBackendHealth(
  signal?: AbortSignal,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<HealthResponse> {
  const requestController = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => requestController.abort(signal?.reason);

  if (signal?.aborted) {
    abortFromCaller();
  } else {
    signal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  const timeout = setTimeout(() => {
    timedOut = true;
    requestController.abort();
  }, timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}/health`, {
      headers: { Accept: "application/json" },
      signal: requestController.signal,
    });

    if (!response.ok) {
      throw new Error(`Backend health check failed with status ${response.status}`);
    }

    const payload: unknown = await response.json();
    if (!isHealthResponse(payload)) {
      throw new Error("Backend returned an invalid health response");
    }

    return payload;
  } catch (error) {
    if (timedOut) {
      throw new Error(`Backend health check timed out after ${timeoutMs}ms`, { cause: error });
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

export interface ApiErrorShape {
  code: string;
  message: string;
  retry_not_before?: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryNotBefore?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface AnswerImageInput {
  mime_type: "image/jpeg" | "image/png";
  data_base64: string;
}

export interface AnswerRequest {
  text?: string;
  image?: AnswerImageInput;
  top_k?: number;
  min_similarity?: number;
  filters?: {
    store_id?: string;
    shelf_id?: string;
    stock_status?: "any" | "low" | "in_stock" | "out_of_stock";
    active_promotions_only?: boolean;
  };
}

export interface AnswerClaim {
  text: string;
  product_id: string;
  source_ids: string[];
  sources: { system: "qdrant" | "postgresql" | "neo4j"; record: string; id: string }[];
}

export interface AnswerResponse {
  request_id: string;
  status: "answered" | "partial" | "insufficient_evidence" | "grounding_failed";
  answer: string | null;
  claims: AnswerClaim[];
  retrieval: {
    request_id: string;
    status: "ok" | "partial" | "no_matches";
    mode: "text" | "image" | "combined" | "reference";
    embedding_origins: string[];
    provider_calls: number;
  };
  coverage: {
    products: number;
    text_vectors: number;
    image_vectors: number;
    text_pending: number;
    image_pending: number;
    scope_products: number;
  };
  warnings: string[];
  provider: {
    name: string;
    model: string;
    calls: number;
    usage: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    } | null;
    finish_reason: string | null;
  };
  grounding: {
    generated_claims: number;
    valid_claims: number;
    rejected_claims: number;
    violations: {
      claim_index: number;
      text: string;
      product_id: string;
      reasons: string[];
    }[];
    semantic_entailment_verified: false;
  };
}

function isAnswerResponse(value: unknown): value is AnswerResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.request_id === "string" &&
    typeof candidate.status === "string" &&
    Array.isArray(candidate.claims) &&
    Array.isArray(candidate.warnings)
  );
}

const ANSWER_TIMEOUT_MS = 180_000;

export async function answerQuery(
  body: AnswerRequest,
  signal?: AbortSignal,
  timeoutMs = ANSWER_TIMEOUT_MS,
): Promise<AnswerResponse> {
  const requestController = new AbortController();
  const abortFromCaller = () => requestController.abort(signal?.reason);
  if (signal?.aborted) {
    abortFromCaller();
  } else {
    signal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  const timeout = setTimeout(() => requestController.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: requestController.signal,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const errorBody =
        payload && typeof payload === "object" && "error" in payload
          ? (payload as { error: ApiErrorShape }).error
          : undefined;
      throw new ApiError(
        response.status,
        errorBody?.code ?? "REQUEST_FAILED",
        errorBody?.message ?? `Answer request failed with status ${response.status}`,
        errorBody?.retry_not_before,
      );
    }
    if (!isAnswerResponse(payload)) {
      throw new ApiError(502, "INVALID_RESPONSE", "Backend returned an invalid answer response");
    }
    return payload;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (requestController.signal.aborted) {
      throw new ApiError(0, "REQUEST_TIMEOUT", "The answer request timed out or was aborted");
    }
    throw new ApiError(0, "NETWORK_ERROR", "Could not reach the backend answer service");
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}
