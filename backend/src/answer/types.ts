import type { Relationship, RetrievalResponse, Retail, Supplier } from "../retrieval/schemas.js";

export const EVIDENCE_CONTEXT_VERSION = "evidence-context-v1" as const;

export type RetrievalCandidate = RetrievalResponse["candidates"][number];

export interface EvidenceContextOptions {
  /** Maximum ranked candidates included. Default 5. */
  maxCandidates?: number;
  /** Maximum Neo4j relationships kept per candidate. Default 10. */
  maxRelationshipsPerCandidate?: number;
  /** Maximum retail placement rows kept per candidate. Default 5. */
  maxRetailPlacementsPerCandidate?: number;
  /** Maximum JSON-serialized packet size in bytes. Default 131072. */
  maxSerializedBytes?: number;
}

export interface RetailPlacementEvidence extends Retail {
  /** null stock means unknown — never interpret it as out of stock. */
  stock_interpretation: "snapshot_value" | "unknown_not_out_of_stock";
}

export interface CandidateEvidence {
  product_id: string;
  rank: number;
  ranking: {
    score: number;
    method: "weighted_reciprocal_rank_fusion_k60";
    interpretation: "ordinal_retrieval_support_not_a_probability";
  };
  embedding_availability: { text: boolean; image: boolean };
  vector_evidence: RetrievalCandidate["vector_evidence"];
  product: RetrievalCandidate["product"];
  retail: RetailPlacementEvidence[];
  retail_truncated: boolean;
  supplier: Supplier | null;
  supplier_status: "reported" | "unavailable_unknown";
  relationships: Relationship[];
  relationships_truncated: boolean;
  missing_data: string[];
  sources: RetrievalCandidate["sources"];
}

export interface EvidenceTruncation {
  candidates: {
    limit: number;
    available: number;
    returned: number;
    dropped: number;
  };
  relationships_per_candidate: {
    limit: number;
    truncated_product_ids: string[];
  };
  retail_placements_per_candidate: {
    limit: number;
    truncated_product_ids: string[];
  };
  serialized_bytes: {
    limit: number;
    actual: number;
    candidates_dropped_for_size: number;
  };
}

export interface EvidenceContextPacket {
  context_version: typeof EVIDENCE_CONTEXT_VERSION;
  request_id: string;
  retrieval: {
    status: RetrievalResponse["status"];
    query: RetrievalResponse["query"];
    snapshot: RetrievalResponse["snapshot"];
    coverage: RetrievalResponse["coverage"];
    filters: RetrievalResponse["filters"];
    source_status: RetrievalResponse["source_status"];
    /** Verbatim retrieval warnings; never filtered or rewritten. */
    warnings: string[];
  };
  grounding: {
    synthetic_retail_data: true;
    required_warning: "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA";
    similarity_is_not_recognition_accuracy: true;
    missing_fields_mean: "unknown_never_negative_facts";
  };
  candidates: CandidateEvidence[];
  truncation: EvidenceTruncation;
}
