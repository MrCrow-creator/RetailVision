import { z } from "zod";
import { productId, responseSchema } from "../retrieval/schemas.js";
import type { LlmUsage } from "./llm.js";

/** Structured output contract requested from the LLM provider (JSON mode). */
export const modelClaimSchema = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  product_id: productId,
  source_ids: z.array(z.string().trim().min(1).max(200)).max(50),
});
export const modelAnswerSchema = z.strictObject({
  /** Model self-assessment; false forces insufficient_evidence downstream. */
  evidence_sufficient: z.boolean().optional(),
  answer: z.string().max(8000),
  claims: z.array(modelClaimSchema).max(50),
});
export type ModelClaim = z.infer<typeof modelClaimSchema>;
export type ModelAnswer = z.infer<typeof modelAnswerSchema>;

export const validatedClaimSchema = z.strictObject({
  text: z.string(),
  product_id: productId,
  source_ids: z.array(z.string()),
  sources: z.array(
    z.strictObject({
      system: z.enum(["qdrant", "postgresql", "neo4j"]),
      record: z.string(),
      id: z.string(),
    }),
  ),
});
export type ValidatedClaim = z.infer<typeof validatedClaimSchema>;

export const claimViolationSchema = z.strictObject({
  claim_index: z.number().int().nonnegative(),
  text: z.string(),
  product_id: z.string(),
  reasons: z.array(z.string()),
});
export type ClaimViolation = z.infer<typeof claimViolationSchema>;

export const answerStatusSchema = z.enum([
  "answered",
  "partial",
  "insufficient_evidence",
  "grounding_failed",
]);
export type AnswerStatus = z.infer<typeof answerStatusSchema>;

export const answerResponseSchema = z.strictObject({
  request_id: z.uuid(),
  status: answerStatusSchema,
  /** Deterministically rendered from validated claims only; null when none survive. */
  answer: z.string().nullable(),
  claims: z.array(validatedClaimSchema),
  retrieval: z.strictObject({
    request_id: z.uuid(),
    status: z.enum(["ok", "partial", "no_matches"]),
    mode: z.enum(["text", "image", "combined", "reference"]),
    embedding_origins: z.array(z.string()),
    provider_calls: z.number().int().nonnegative(),
  }),
  coverage: responseSchema.shape.coverage,
  warnings: z.array(z.string()),
  provider: z.strictObject({
    name: z.string(),
    model: z.string(),
    calls: z.number().int().nonnegative(),
    usage: z
      .strictObject({
        prompt_tokens: z.number(),
        completion_tokens: z.number(),
        total_tokens: z.number(),
      })
      .nullable(),
    finish_reason: z.string().nullable(),
  }),
  grounding: z.strictObject({
    generated_claims: z.number().int().nonnegative(),
    valid_claims: z.number().int().nonnegative(),
    rejected_claims: z.number().int().nonnegative(),
    violations: z.array(claimViolationSchema),
    /** Structural source-ID checks only; semantic entailment is NOT verified. */
    semantic_entailment_verified: z.literal(false),
  }),
});
export type AnswerResponse = z.infer<typeof answerResponseSchema>;
export type { LlmUsage };
