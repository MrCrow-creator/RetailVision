import { createHash } from "node:crypto";
import type { Modality, Product } from "./schemas.js";

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
export const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
export function pointId(productId: string): string {
  const namespace = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
  const bytes = createHash("sha1")
    .update(namespace)
    .update(`https://retailvision.local/products/${productId}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
export function embeddingKey(
  product: Product,
  modality: Modality,
  model: string,
  dimension: number,
): string {
  return sha256(
    canonical({
      product_id: product.product_id,
      modality,
      source_sha256:
        modality === "text"
          ? sha256(`title: ${product.product_name} | text: ${product.search_text}`)
          : product.image_sha256,
      model,
      dimension,
      preprocessing: "gemini2-document-image-v1",
    }),
  );
}
