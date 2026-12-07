import { z } from "zod";
import { RetrievalError } from "./errors.js";
import { embeddingKey, pointId } from "./identity.js";
import { jsonRequest } from "./http.js";
import {
  embeddingResponseSchema,
  type Context,
  type Modality,
  type Product,
  type QueryVector,
  type RetrievalRequest,
  type SearchHit,
} from "./schemas.js";

export interface VectorConfig {
  aiServiceUrl: string;
  qdrantUrl: string;
  qdrantKey: string;
  collection: string;
  model: string;
  dimension: number;
  timeoutMs: number;
}
const pointSchema = z.object({
  id: z.string(),
  payload: z.record(z.string(), z.unknown()),
  vector: z.record(z.string(), z.array(z.number())).default({}),
});
const hitSchema = z.object({
  id: z.string(),
  score: z.number().finite(),
  payload: z.record(z.string(), z.unknown()),
});
export function validateVector(values: number[], dimension: number): void {
  if (
    values.length !== dimension ||
    values.some((v) => !Number.isFinite(v)) ||
    Math.hypot(...values) < 1e-12
  ) {
    throw new RetrievalError(
      502,
      "INVALID_VECTOR",
      "Vector dimensions or numeric values are invalid.",
    );
  }
}
export class VectorClient {
  private base: string;
  constructor(
    private config: VectorConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(config.collection))
      throw new Error("Invalid collection configuration");
    this.base = `${config.qdrantUrl.replace(/\/$/, "")}/collections/${config.collection}`;
  }
  private async request(path: string, body?: unknown) {
    const result = await jsonRequest(
      this.fetchImpl,
      this.base + path,
      Math.min(this.config.timeoutMs, 30_000),
      {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "api-key": this.config.qdrantKey },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      "QDRANT",
    );
    return z.object({ result: z.unknown() }).parse(result).result;
  }
  private filter(context: Context, target: Modality, eligible?: string[]) {
    return {
      must: [
        { key: "snapshot_id", match: { value: context.snapshot_id } },
        { key: "embedding_model", match: { value: this.config.model } },
        { key: "embedding_dimension", match: { value: this.config.dimension } },
        { has_vector: target },
        ...(eligible ? [{ key: "product_id", match: { any: eligible } }] : []),
      ],
    };
  }
  async coverage(context: Context): Promise<{ text: number; image: number }> {
    const info = z
      .object({
        config: z.object({
          params: z.object({
            vectors: z.record(z.string(), z.object({ size: z.number(), distance: z.string() })),
          }),
        }),
      })
      .parse(await this.request(""));
    for (const slot of ["text", "image"] as const) {
      if (
        info.config.params.vectors[slot]?.size !== this.config.dimension ||
        info.config.params.vectors[slot]?.distance !== "Cosine"
      ) {
        throw new RetrievalError(
          503,
          "VECTOR_CONFIG_MISMATCH",
          "Qdrant configuration differs from the embedding contract.",
        );
      }
    }
    const counts = await Promise.all(
      (["text", "image"] as const).map(
        async (slot) =>
          z.object({ count: z.number().int().nonnegative() }).parse(
            await this.request("/points/count", {
              exact: true,
              filter: this.filter(context, slot),
            }),
          ).count,
      ),
    );
    return { text: counts[0] ?? 0, image: counts[1] ?? 0 };
  }
  async embed(
    request: RetrievalRequest,
  ): Promise<{ vectors: QueryVector[]; provider_calls: number }> {
    const result = embeddingResponseSchema.parse(
      await jsonRequest(
        this.fetchImpl,
        new URL("/embeddings/query", this.config.aiServiceUrl).toString(),
        this.config.timeoutMs,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: request.text, image: request.image }),
        },
        "QUERY_EMBEDDING",
      ),
    );
    const expected = [request.text ? "text" : null, request.image ? "image" : null]
      .filter(Boolean)
      .sort();
    if (
      result.model !== this.config.model ||
      result.dimension !== this.config.dimension ||
      JSON.stringify(result.vectors.map((v) => v.modality).sort()) !== JSON.stringify(expected)
    ) {
      throw new RetrievalError(
        502,
        "QUERY_EMBEDDING_CONTRACT",
        "AI service returned the wrong model or modalities.",
      );
    }
    for (const vector of result.vectors) validateVector(vector.values, this.config.dimension);
    return result;
  }
  async search(
    query: QueryVector,
    target: Modality,
    context: Context,
    eligible: string[],
    topK: number,
    threshold: number,
  ): Promise<SearchHit[]> {
    validateVector(query.values, this.config.dimension);
    const result = z.object({ points: z.array(hitSchema) }).parse(
      await this.request("/points/query", {
        query: query.values,
        using: target,
        limit: topK,
        score_threshold: threshold,
        with_payload: true,
        with_vector: false,
        params: { exact: true },
        filter: this.filter(context, target, eligible),
      }),
    );
    const allowed = new Set(eligible),
      seen = new Set<string>();
    for (const hit of result.points) {
      const pid = hit.payload.product_id;
      if (
        typeof pid !== "string" ||
        !allowed.has(pid) ||
        seen.has(pid) ||
        pointId(pid) !== hit.id ||
        hit.payload.snapshot_id !== context.snapshot_id ||
        hit.payload.embedding_model !== this.config.model ||
        hit.payload.embedding_dimension !== this.config.dimension
      ) {
        throw new RetrievalError(
          502,
          "VECTOR_IDENTITY_MISMATCH",
          "Vector results failed source identity validation.",
        );
      }
      seen.add(pid);
    }
    return result.points;
  }
  async stored(products: Product[], context: Context) {
    const points = z.array(pointSchema).parse(
      await this.request("/points", {
        ids: products.map((p) => pointId(p.product_id)),
        with_payload: true,
        with_vector: true,
      }),
    );
    const found = new Map(points.map((p) => [p.id, p]));
    if (found.size !== products.length || points.length !== products.length)
      throw new RetrievalError(
        502,
        "VECTOR_IDENTITY_MISMATCH",
        "Missing or duplicate Qdrant product points.",
      );
    return new Map(
      products.map((product) => {
        const point = found.get(pointId(product.product_id));
        if (
          !point ||
          point.payload.product_id !== product.product_id ||
          point.payload.barcode !== product.barcode ||
          point.payload.product_name !== product.product_name ||
          point.payload.snapshot_id !== context.snapshot_id ||
          point.payload.embedding_model !== this.config.model ||
          point.payload.embedding_dimension !== this.config.dimension
        ) {
          throw new RetrievalError(
            502,
            "VECTOR_IDENTITY_MISMATCH",
            "Product payload disagrees with PostgreSQL.",
          );
        }
        for (const slot of ["text", "image"] as const) {
          const values = point.vector[slot];
          if (values) {
            validateVector(values, this.config.dimension);
            if (
              point.payload[`embedding_${slot}_cache_key`] !==
              embeddingKey(product, slot, this.config.model, this.config.dimension)
            ) {
              throw new RetrievalError(
                502,
                "VECTOR_PROVENANCE_MISMATCH",
                "Stored embedding provenance does not match the source product.",
              );
            }
          }
        }
        return [product.product_id, point.vector];
      }),
    );
  }
}
