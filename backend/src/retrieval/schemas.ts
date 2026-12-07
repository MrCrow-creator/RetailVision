import { z } from "zod";

export const productId = z.string().regex(/^OFF_[0-9]{8,14}$/);
export const modality = z.enum(["text", "image"]);
export const imageInput = z.strictObject({
  mime_type: z.enum(["image/jpeg", "image/png"]),
  data_base64: z
    .string()
    .min(1)
    .max(6990508)
    .refine((value) => {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return false;
      const data = Buffer.from(value, "base64");
      return data.length <= 5242880 && data.toString("base64") === value;
    }, "Invalid or oversized base64 image"),
});
export const filtersSchema = z.strictObject({
  store_id: z
    .string()
    .regex(/^STORE_[0-9]{3}$/)
    .optional(),
  shelf_id: z
    .string()
    .regex(/^SHELF_[0-9]{3}_[0-9]{2}$/)
    .optional(),
  stock_status: z.enum(["any", "low", "in_stock", "out_of_stock"]).default("any"),
  active_promotions_only: z.boolean().default(false),
});
export const requestSchema = z
  .strictObject({
    text: z.string().trim().min(1).max(4000).optional(),
    image: imageInput.optional(),
    reference: z.strictObject({ product_id: productId, modality }).optional(),
    top_k: z.number().int().min(1).max(20).default(5),
    min_similarity: z.number().min(-1).max(1).default(0),
    filters: filtersSchema.default({ stock_status: "any", active_promotions_only: false }),
  })
  .superRefine((value, ctx) => {
    if (
      (!value.text && !value.image && !value.reference) ||
      (value.reference && (value.text || value.image))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Provide text, image, both, or an exclusive product reference",
      });
    }
  });
export type RetrievalRequest = z.infer<typeof requestSchema>;
export type Filters = z.infer<typeof filtersSchema>;
export type Modality = z.infer<typeof modality>;
export const vectorSchema = z.array(z.number().finite());
export const queryVectorSchema = z.object({
  modality,
  values: vectorSchema,
  cache_key: z.string(),
  origin: z.enum(["query_cache", "catalog_image_cache", "gemini", "catalog_reference"]),
});
export const embeddingResponseSchema = z.object({
  model: z.string(),
  dimension: z.number().int().positive(),
  vectors: z.array(queryVectorSchema),
  provider_calls: z.number().int().nonnegative(),
});
export type QueryVector = z.infer<typeof queryVectorSchema>;
export const productSchema = z.object({
  product_id: productId,
  barcode: z.string(),
  product_name: z.string(),
  brand: z.string(),
  category: z.string(),
  ingredients: z.string(),
  nutrition: z.record(z.string(), z.number()),
  nutrition_basis: z.string(),
  country: z.string(),
  packaging: z.string(),
  quantity: z.string(),
  source: z.string(),
  source_product_url: z.string(),
  image_url: z.string(),
  image_valid: z.boolean(),
  image_format: z.string(),
  image_sha256: z.string(),
  nutrition_review_required: z.boolean(),
  search_text: z.string(),
  brand_normalized: z.array(z.string()),
  category_normalized: z.array(z.string()),
});
export type Product = z.infer<typeof productSchema>;
export const supplierSchema = z.object({
  supplier_id: z.string(),
  supplier_name: z.string(),
  region: z.string(),
  is_synthetic: z.literal(true),
});
export const retailSchema = z.object({
  product_id: productId,
  placement_id: z.string(),
  store_id: z.string(),
  store_name: z.string(),
  shelf_id: z.string(),
  shelf_name: z.string(),
  stock: z.number().int().nonnegative().nullable(),
  reorder_level: z.number().int().positive().nullable(),
  max_stock: z.number().int().positive().nullable(),
  low_stock: z.boolean().nullable(),
  stock_deficit: z.number().int().nonnegative().nullable(),
  units_sold_7d: z.number().int().nonnegative().nullable(),
  units_sold_30d: z.number().int().nonnegative().nullable(),
  base_price: z.string().nullable(),
  current_price: z.string().nullable(),
  currency: z.literal("INR").nullable(),
  promotion: z
    .object({
      promotion_id: z.string(),
      promotion_name: z.string(),
      promotion_type: z.string(),
      discount_percentage: z.number(),
      start_date: z.string(),
      end_date: z.string(),
      active: z.boolean(),
      is_synthetic: z.literal(true),
    })
    .nullable(),
  is_synthetic: z.literal(true),
});
export type Retail = z.infer<typeof retailSchema>;
export type Supplier = z.infer<typeof supplierSchema>;
export interface Evidence {
  product: Product;
  retail: Retail[];
  supplier: Supplier | null;
}
export interface Context {
  snapshot_id: string;
  as_of_date: string;
  products: number;
  image_targets: number;
}
export interface SearchHit {
  id: string;
  score: number;
  payload: Record<string, unknown>;
}
export interface Channel {
  name: string;
  query_modality: Modality;
  target_modality: Modality;
  weight: number;
  hits: SearchHit[];
}
export const relationshipSchema = z.object({
  relationship_id: z.string(),
  type: z.enum([
    "HAS_PRODUCT",
    "BELONGS_TO",
    "SUPPLIES",
    "LOCATED_ON",
    "LOCATED_IN",
    "HAS_PROMOTION",
  ]),
  from: z.string(),
  to: z.string(),
  context: z.record(z.string(), z.union([z.string(), z.boolean()])),
});
export type Relationship = z.infer<typeof relationshipSchema>;
export const responseSchema = z.object({
  request_id: z.uuid(),
  status: z.enum(["ok", "partial", "no_matches"]),
  query: z.object({
    mode: z.enum(["text", "image", "combined", "reference"]),
    embedding_origins: z.array(z.string()),
    provider_calls: z.number().int(),
  }),
  snapshot: z.object({
    id: z.string(),
    operational_as_of: z.string(),
    retail_is_synthetic: z.literal(true),
  }),
  coverage: z.object({
    products: z.number().int(),
    text_vectors: z.number().int(),
    image_vectors: z.number().int(),
    text_pending: z.number().int(),
    image_pending: z.number().int(),
    scope_products: z.number().int(),
  }),
  filters: filtersSchema,
  source_status: z.object({
    postgresql: z.literal("available"),
    qdrant: z.enum(["available", "not_needed"]),
    neo4j: z.enum(["available", "unavailable", "not_needed"]),
  }),
  candidates: z.array(
    z.object({
      product_id: productId,
      rank: z.number().int(),
      ranking_score: z.number(),
      ranking_method: z.literal("weighted_reciprocal_rank_fusion_k60"),
      confidence: z.object({
        kind: z.literal("uncalibrated_retrieval_support"),
        supporting_searches: z.number().int(),
        possible_searches: z.number().int(),
        recognition_accuracy: z.null(),
      }),
      vector_evidence: z.array(
        z.object({
          channel: z.string(),
          query_modality: modality,
          target_modality: modality,
          rank: z.number().int(),
          cosine_similarity: z.number(),
          point_id: z.string(),
        }),
      ),
      product: productSchema.omit({ search_text: true, image_sha256: true }),
      embedding_availability: z.object({ text: z.boolean(), image: z.boolean() }),
      retail: z.array(retailSchema),
      supplier: supplierSchema.nullable(),
      relationships: z.array(relationshipSchema),
      missing_data: z.array(z.string()),
      sources: z.array(
        z.object({
          system: z.enum(["qdrant", "postgresql", "neo4j"]),
          record: z.string(),
          id: z.string(),
        }),
      ),
    }),
  ),
  warnings: z.array(z.string()),
});
export type RetrievalResponse = z.infer<typeof responseSchema>;
