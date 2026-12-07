import { randomUUID } from "node:crypto";
import { RetrievalError } from "./errors.js";
import { rankCandidates } from "./fusion.js";
import { GraphEvidence } from "./graph.js";
import { SqlEvidence } from "./sql.js";
import { VectorClient, type VectorConfig } from "./vectors.js";
import {
  responseSchema,
  type Channel,
  type QueryVector,
  type RetrievalRequest,
  type RetrievalResponse,
} from "./schemas.js";

export interface RetrievalConfig extends VectorConfig {
  postgresUrl: string;
  neo4jUri: string;
  neo4jUser: string;
  neo4jPassword: string;
  neo4jDatabase: string;
}
export interface RetrievalApi {
  retrieve(request: RetrievalRequest): Promise<RetrievalResponse>;
  close?(): Promise<void>;
}
export class RetrievalService implements RetrievalApi {
  constructor(
    private sql: Pick<SqlEvidence, "context" | "eligible" | "hydrate" | "close">,
    private vectors: Pick<VectorClient, "coverage" | "embed" | "search" | "stored">,
    private graph: Pick<GraphEvidence, "retrieve" | "close">,
  ) {}
  async close() {
    await Promise.all([this.sql.close(), this.graph.close()]);
  }
  async retrieve(request: RetrievalRequest): Promise<RetrievalResponse> {
    const context = await this.sql.context();
    const eligible = await this.sql.eligible(request.filters, context);
    const counts = await this.vectors.coverage(context);
    if (counts.text > context.products || counts.image > context.image_targets)
      throw new RetrievalError(
        502,
        "VECTOR_COVERAGE_MISMATCH",
        "Vector coverage exceeds canonical targets.",
      );
    const mode = request.reference
      ? "reference"
      : request.text && request.image
        ? "combined"
        : request.text
          ? "text"
          : "image";
    const response: RetrievalResponse = {
      request_id: randomUUID(),
      status: "no_matches",
      query: { mode, embedding_origins: [], provider_calls: 0 },
      snapshot: {
        id: context.snapshot_id,
        operational_as_of: context.as_of_date,
        retail_is_synthetic: true,
      },
      coverage: {
        products: context.products,
        text_vectors: counts.text,
        image_vectors: counts.image,
        text_pending: context.products - counts.text,
        image_pending: context.image_targets - counts.image,
        scope_products: eligible.length,
      },
      filters: request.filters,
      source_status: { postgresql: "available", qdrant: "available", neo4j: "not_needed" },
      candidates: [],
      warnings: [
        "SIMILARITY_IS_NOT_RECOGNITION_ACCURACY",
        "RETAIL_VALUES_ARE_SYNTHETIC_SNAPSHOT_DATA",
      ],
    };
    if (counts.text < context.products || counts.image < context.image_targets)
      response.warnings.push("PARTIAL_EMBEDDING_COVERAGE");
    if (!eligible.length) return responseSchema.parse(response);
    let queries: QueryVector[];
    if (request.reference) {
      const evidence = await this.sql.hydrate(
        [request.reference.product_id],
        request.filters,
        context,
      );
      const product = evidence.get(request.reference.product_id)?.product;
      if (!product)
        throw new RetrievalError(404, "REFERENCE_NOT_FOUND", "Reference product does not exist.");
      const stored = await this.vectors.stored([product], context);
      const values = stored.get(product.product_id)?.[request.reference.modality];
      if (!values)
        throw new RetrievalError(
          409,
          "EMBEDDING_PENDING",
          "The reference product's requested embedding is not available.",
        );
      queries = [
        {
          modality: request.reference.modality,
          values,
          cache_key: "",
          origin: "catalog_reference",
        },
      ];
    } else {
      const embedded = await this.vectors.embed(request);
      queries = embedded.vectors;
      response.query.provider_calls = embedded.provider_calls;
    }
    response.query.embedding_origins = queries.map((q) => q.origin);
    const channels: Channel[] = await Promise.all(
      queries.flatMap((query) =>
        (["text", "image"] as const).map(async (target) => ({
          name: `${query.modality}_to_${target}`,
          query_modality: query.modality,
          target_modality: target,
          weight: query.modality === target ? 1 : 0.7,
          hits: counts[target]
            ? await this.vectors.search(
                query,
                target,
                context,
                eligible,
                Math.min(60, request.top_k * 3),
                request.min_similarity,
              )
            : [],
        })),
      ),
    );
    const ranked = rankCandidates(channels, request.top_k);
    if (!ranked.length) return responseSchema.parse(response);
    const evidence = await this.sql.hydrate(
      ranked.map((r) => r.product_id),
      request.filters,
      context,
    );
    if (evidence.size !== ranked.length)
      throw new RetrievalError(
        502,
        "PRODUCT_MAPPING_FAILED",
        "A retrieved product ID is absent from PostgreSQL.",
      );
    const stored = await this.vectors.stored(
      [...evidence.values()].map((e) => e.product),
      context,
    );
    let graph = new Map<
      string,
      { relationships: RetrievalResponse["candidates"][number]["relationships"]; missing: number }
    >();
    response.source_status.neo4j = "available";
    try {
      graph = await this.graph.retrieve(evidence, context);
    } catch (error) {
      if (!(error instanceof RetrievalError) || error.code !== "NEO4J_UNAVAILABLE") throw error;
      response.source_status.neo4j = "unavailable";
      response.warnings.push("GRAPH_UNAVAILABLE");
    }
    response.status = response.source_status.neo4j === "available" ? "ok" : "partial";
    response.candidates = ranked.map((rank, index) => {
      const item = evidence.get(rank.product_id);
      if (!item)
        throw new RetrievalError(
          502,
          "PRODUCT_MAPPING_FAILED",
          "Retrieved product lacks SQL evidence.",
        );
      const graphItem = graph.get(rank.product_id);
      const relationships = graphItem?.relationships ?? [];
      const missing = [
        !item.supplier ? "supplier" : null,
        !item.retail.length ? "retail_placements" : null,
        !item.product.ingredients ? "ingredients" : null,
        !item.product.category ? "category" : null,
        response.source_status.neo4j !== "available" ? "graph" : null,
        graphItem?.missing ? "graph_relationships" : null,
      ].filter((s): s is string => s !== null);
      for (const row of item.retail) {
        if (row.stock === null) missing.push(`inventory:${row.placement_id}`);
        if (row.units_sold_30d === null) missing.push(`sales:${row.placement_id}`);
        if (row.base_price === null) missing.push(`pricing:${row.placement_id}`);
      }
      if (graphItem?.missing) {
        response.status = "partial";
        response.warnings.push("INCOMPLETE_GRAPH_EVIDENCE");
      }
      if (item.product.nutrition_review_required)
        response.warnings.push(`NUTRITION_REQUIRES_REVIEW:${rank.product_id}`);
      const availability = stored.get(rank.product_id) ?? {};
      return {
        product_id: rank.product_id,
        rank: index + 1,
        ranking_score: rank.score,
        ranking_method: "weighted_reciprocal_rank_fusion_k60" as const,
        confidence: {
          kind: "uncalibrated_retrieval_support" as const,
          supporting_searches: rank.matches.length,
          possible_searches: channels.length,
          recognition_accuracy: null,
        },
        vector_evidence: rank.matches,
        product: item.product,
        embedding_availability: { text: !!availability.text, image: !!availability.image },
        retail: item.retail,
        supplier: item.supplier,
        relationships,
        missing_data: missing,
        sources: [
          {
            system: "qdrant" as const,
            record: "product_point",
            id: rank.matches[0]?.point_id ?? "",
          },
          { system: "postgresql" as const, record: "products", id: rank.product_id },
          ...item.retail.map((r) => ({
            system: "postgresql" as const,
            record: "placement_inventory_sales_prices_promotions",
            id: r.placement_id,
          })),
          ...(item.supplier
            ? [
                {
                  system: "postgresql" as const,
                  record: "suppliers",
                  id: item.supplier.supplier_id,
                },
              ]
            : []),
          ...relationships.map((r) => ({
            system: "neo4j" as const,
            record: r.type,
            id: r.relationship_id,
          })),
        ],
      };
    });
    response.warnings = [...new Set(response.warnings)];
    return responseSchema.parse(response);
  }
}
export function createRetrievalService(config: RetrievalConfig, fetchImpl: typeof fetch = fetch) {
  return new RetrievalService(
    new SqlEvidence(config.postgresUrl, config.timeoutMs),
    new VectorClient(config, fetchImpl),
    new GraphEvidence(
      config.neo4jUri,
      config.neo4jUser,
      config.neo4jPassword,
      config.neo4jDatabase,
      config.timeoutMs,
    ),
  );
}
