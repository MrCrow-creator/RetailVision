export interface LlmGenerateRequest {
  /** Optional system instructions. */
  system?: string;
  /** Required user input (evidence packet serialization, question, etc.). */
  user: string;
  /** Upper bound on generated output tokens. */
  maxOutputTokens?: number;
  /** Request provider-native JSON object output where supported. */
  jsonMode?: boolean;
}

export interface LlmUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface LlmGeneration {
  text: string;
  model: string;
  usage: LlmUsage | null;
  /** Provider finish reason, e.g. "stop", "length", "content_filter". */
  finishReason: string | null;
  /** Populated when the provider refused or filtered the completion. */
  refusal: string | null;
}

export interface LlmProvider {
  readonly name: string;
  /** False when credentials/configuration are absent; generate() must not be called. */
  readonly configured: boolean;
  generate(request: LlmGenerateRequest): Promise<LlmGeneration>;
}

export class LlmError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
