import type { RetrievalApi } from "../retrieval/service.js";
import type { RetrievalRequest, RetrievalResponse } from "../retrieval/schemas.js";
import { buildEvidenceContext } from "./context.js";
import { validateClaims } from "./grounding.js";
import { LlmError, type LlmProvider, type LlmUsage } from "./llm.js";
import {
  answerResponseSchema,
  modelAnswerSchema,
  type AnswerResponse,
  type AnswerStatus,
  type ClaimViolation,
  type ValidatedClaim,
} from "./schemas.js";
import type { EvidenceContextOptions, EvidenceContextPacket } from "./types.js";

export const ANSWER_SYSTEM_PROMPT = `You are a grounded retail evidence assistant. You will receive a JSON EvidenceContextPacket produced by a retrieval pipeline.

Rules:
- Use ONLY information present in the packet. Never invent product names, brands, ingredients, nutrition, prices, stock, suppliers, or relationships.
- Never infer or guess missing values. Missing stock means unknown, not out of stock. Missing supplier means unavailable, not that no supplier exists.
- Retail prices, stock and promotions are synthetic snapshot data; say so whenever you discuss them.
- Ranking scores and cosine similarities are retrieval support signals only — never describe them as confidence probabilities or recognition accuracy.
- For image or combined queries, describe candidates strictly as similarity matches ranked by vector search; never claim a product is identified, recognized, or verified from the image alone.
- If the evidence is insufficient to answer, set evidence_sufficient=false and return an empty claims array instead of guessing.
- Every factual claim must cite the product_id it refers to and the source_ids from that candidate's "sources" list that support it.
- Do not introduce external knowledge.
- Respond with JSON only: {"evidence_sufficient": boolean, "answer": string, "claims": [{"text": string, "product_id": string, "source_ids": [string]}]}.`;

export interface AnswerServiceDeps {
  retrieval: Pick<RetrievalApi, "retrieve">;
  provider: LlmProvider;
}

export interface AnswerServiceOptions {
  context?: EvidenceContextOptions;
  maxOutputTokens?: number;
}

interface ProviderMeta {
  name: string;
  model: string;
  calls: number;
  usage: LlmUsage | null;
  finish_reason: string | null;
}

function respond(
  packet: EvidenceContextPacket,
  retrieval: RetrievalResponse,
  status: AnswerStatus,
  claims: ValidatedClaim[],
  provider: ProviderMeta,
  violations: ClaimViolation[],
  generatedClaims: number,
): AnswerResponse {
  const warnings = [
    ...new Set([
      ...packet.retrieval.warnings,
      ...(violations.length ? ["GROUNDING_CLAIMS_FILTERED"] : []),
    ]),
  ];
  return answerResponseSchema.parse({
    request_id: packet.request_id,
    status,
    answer: claims.length ? claims.map((claim) => `- ${claim.text}`).join("\n") : null,
    claims,
    retrieval: {
      request_id: retrieval.request_id,
      status: retrieval.status,
      mode: retrieval.query.mode,
      embedding_origins: retrieval.query.embedding_origins,
      provider_calls: retrieval.query.provider_calls,
    },
    coverage: packet.retrieval.coverage,
    warnings,
    provider,
    grounding: {
      generated_claims: generatedClaims,
      valid_claims: claims.length,
      rejected_claims: violations.length,
      violations,
      semantic_entailment_verified: false,
    },
  });
}

export class AnswerService {
  constructor(
    private deps: AnswerServiceDeps,
    private options: AnswerServiceOptions = {},
  ) {}

  async answer(request: RetrievalRequest): Promise<AnswerResponse> {
    const retrieval = await this.deps.retrieval.retrieve(request);
    const packet = buildEvidenceContext(retrieval, this.options.context);
    const idleProvider: ProviderMeta = {
      name: this.deps.provider.name,
      model: "",
      calls: 0,
      usage: null,
      finish_reason: null,
    };

    if (packet.candidates.length === 0) {
      return respond(packet, retrieval, "insufficient_evidence", [], idleProvider, [], 0);
    }

    const questionText =
      request.text?.trim() ||
      (request.reference
        ? `catalog reference ${request.reference.product_id} (${request.reference.modality})`
        : request.image
          ? "image query"
          : "combined query");
    const generation = await this.deps.provider.generate({
      system: ANSWER_SYSTEM_PROMPT,
      user: `Question: ${questionText}\n\nEvidenceContextPacket (JSON):\n${JSON.stringify(packet)}`,
      jsonMode: true,
      maxOutputTokens: this.options.maxOutputTokens,
    });
    const provider: ProviderMeta = {
      name: this.deps.provider.name,
      model: generation.model,
      calls: 1,
      usage: generation.usage,
      finish_reason: generation.finishReason,
    };

    if (generation.refusal) {
      throw new LlmError(502, "LLM_REFUSAL", "The model declined to generate an answer.");
    }
    if (generation.finishReason === "length") {
      throw new LlmError(502, "LLM_INCOMPLETE_OUTPUT", "The model output was truncated.");
    }

    let raw: unknown;
    try {
      raw = JSON.parse(generation.text);
    } catch {
      throw new LlmError(502, "LLM_INVALID_JSON", "The model returned invalid JSON.");
    }
    const parsed = modelAnswerSchema.safeParse(raw);
    if (!parsed.success) {
      throw new LlmError(
        502,
        "LLM_INVALID_OUTPUT",
        "The model response did not match the answer contract.",
      );
    }

    const generated = parsed.data.claims.length;
    if (parsed.data.evidence_sufficient === false || generated === 0) {
      return respond(packet, retrieval, "insufficient_evidence", [], provider, [], generated);
    }

    const { valid, violations } = validateClaims(parsed.data.claims, packet);
    if (valid.length === 0) {
      return respond(packet, retrieval, "grounding_failed", [], provider, violations, generated);
    }
    const status: AnswerStatus =
      violations.length > 0 || retrieval.status === "partial" ? "partial" : "answered";
    return respond(packet, retrieval, status, valid, provider, violations, generated);
  }
}
