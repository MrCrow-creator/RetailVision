import { z } from "zod";
import { LlmError, type LlmGenerateRequest, type LlmGeneration, type LlmProvider } from "./llm.js";

export interface GroqConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
  reasoningEffort?: "low" | "medium" | "high";
}

export const DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

const chatResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          refusal: z.string().nullable().optional(),
        }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().nonnegative(),
      completion_tokens: z.number().nonnegative(),
      total_tokens: z.number().nonnegative(),
    })
    .nullable()
    .optional(),
});

function retryAfterSeconds(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
}

export class GroqProvider implements LlmProvider {
  readonly name = "groq";

  constructor(
    private config: GroqConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  get configured(): boolean {
    return this.config.apiKey.trim().length > 0;
  }

  async generate(request: LlmGenerateRequest): Promise<LlmGeneration> {
    if (!this.configured) {
      throw new LlmError(
        503,
        "LLM_NOT_CONFIGURED",
        "Groq is not configured; set GROQ_API_KEY to enable answer generation.",
      );
    }
    const messages = [
      ...(request.system ? [{ role: "system", content: request.system }] : []),
      { role: "user", content: request.user },
    ];
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.config.baseUrl.replace(/\/$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify({
            model: this.config.model,
            messages,
            max_completion_tokens: request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
            ...(request.jsonMode ? { response_format: { type: "json_object" } } : {}),
            ...(this.config.reasoningEffort
              ? { reasoning_effort: this.config.reasoningEffort }
              : {}),
          }),
          signal: AbortSignal.timeout(this.config.timeoutMs),
        },
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new LlmError(504, "LLM_TIMEOUT", "Groq request timed out.");
      }
      throw new LlmError(503, "LLM_UNAVAILABLE", "Groq request failed or is unreachable.");
    }
    if (!response.ok) {
      const retry = retryAfterSeconds(response);
      let detail = "";
      try {
        const body = (await response.json()) as { error?: { message?: unknown } };
        if (typeof body.error?.message === "string") {
          detail = ` ${body.error.message.slice(0, 200)}`;
        }
      } catch {
        // Error body unavailable or not JSON; keep the generic message.
      }
      if (response.status === 401 || response.status === 403) {
        throw new LlmError(
          502,
          "LLM_AUTH_FAILED",
          `Groq rejected the configured credentials.${detail}`,
          retry,
        );
      }
      if (response.status === 429) {
        throw new LlmError(
          429,
          "LLM_RATE_LIMITED",
          `Groq rate limit reached; retry later.${detail}`,
          retry,
        );
      }
      if (response.status >= 500) {
        throw new LlmError(
          502,
          "LLM_PROVIDER_ERROR",
          `Groq returned a server error.${detail}`,
          retry,
        );
      }
      throw new LlmError(
        502,
        "LLM_REQUEST_REJECTED",
        `Groq rejected the generation request.${detail}`,
        retry,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new LlmError(502, "LLM_MALFORMED_RESPONSE", "Groq returned invalid JSON.");
    }
    const parsed = chatResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new LlmError(
        502,
        "LLM_MALFORMED_RESPONSE",
        "Groq response did not match the chat completion contract.",
      );
    }
    const choice = parsed.data.choices[0];
    const content = choice?.message.content;
    const refusal = choice?.message.refusal ?? null;
    if ((typeof content !== "string" || content.length === 0) && !refusal) {
      throw new LlmError(502, "LLM_EMPTY_COMPLETION", "Groq returned no generated text.");
    }
    return {
      text: typeof content === "string" ? content : "",
      model: parsed.data.model ?? this.config.model,
      usage: parsed.data.usage ?? null,
      finishReason: choice?.finish_reason ?? null,
      refusal,
    };
  }
}

export function createGroqProvider(
  config: GroqConfig,
  fetchImpl: typeof fetch = fetch,
): GroqProvider {
  return new GroqProvider(config, fetchImpl);
}
