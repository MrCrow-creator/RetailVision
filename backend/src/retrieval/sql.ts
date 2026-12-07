import { Pool } from "pg";
import { z } from "zod";
import { RetrievalError } from "./errors.js";
import {
  productSchema,
  retailSchema,
  supplierSchema,
  type Context,
  type Evidence,
  type Filters,
} from "./schemas.js";

const joins = `FROM retailvision.placements pl
  LEFT JOIN retailvision.inventory i ON i.placement_id=pl.placement_id
  LEFT JOIN retailvision.product_promotions pp ON pp.placement_id=pl.placement_id
  LEFT JOIN retailvision.promotions promo ON promo.promotion_id=pp.promotion_id`;
const scope = `($2::text IS NULL OR pl.store_id=$2) AND ($3::text IS NULL OR pl.shelf_id=$3)
  AND ($4::text='any' OR ($4='low' AND i.stock<i.reorder_level)
    OR ($4='in_stock' AND i.stock>0) OR ($4='out_of_stock' AND i.stock=0))
  AND (NOT $5::boolean OR $6::date BETWEEN promo.start_date AND promo.end_date)`;

export class SqlEvidence {
  private pool: Pool | null;
  constructor(url: string, timeoutMs: number) {
    this.pool = url
      ? new Pool({
          connectionString: url,
          max: 4,
          connectionTimeoutMillis: timeoutMs,
          idleTimeoutMillis: 10000,
          options: `-c default_transaction_read_only=on -c statement_timeout=${timeoutMs}`,
        })
      : null;
    this.pool?.on("error", () => {
      /* Per-request failures are converted to safe API errors. */
    });
  }
  async close() {
    await this.pool?.end();
  }
  private async query(text: string, values: unknown[] = []) {
    if (!this.pool)
      throw new RetrievalError(503, "POSTGRES_UNAVAILABLE", "PostgreSQL is not configured.");
    try {
      return (await this.pool.query<Record<string, unknown>>(text, values)).rows;
    } catch {
      throw new RetrievalError(503, "POSTGRES_UNAVAILABLE", "PostgreSQL evidence is unavailable.");
    }
  }
  async context(): Promise<Context> {
    const rows = await this.query(`SELECT snapshot_id, metadata->>'as_of_date' AS as_of_date,
      (SELECT count(*)::int FROM retailvision.products) AS products,
      (SELECT count(*)::int FROM retailvision.products WHERE image_valid AND image_format IN ('JPEG','PNG')) AS image_targets
      FROM retailvision.dataset_state WHERE singleton`);
    if (rows.length !== 1)
      throw new RetrievalError(503, "DATASET_MISMATCH", "Loaded snapshot metadata is missing.");
    return z
      .object({
        snapshot_id: z.string().min(1),
        as_of_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        products: z.number(),
        image_targets: z.number(),
      })
      .parse(rows[0]);
  }
  async eligible(filters: Filters, context: Context): Promise<string[]> {
    if (
      filters.store_id &&
      !(
        await this.query("SELECT store_id FROM retailvision.stores WHERE store_id=$1", [
          filters.store_id,
        ])
      ).length
    ) {
      throw new RetrievalError(404, "SCOPE_NOT_FOUND", "Store does not exist.");
    }
    if (filters.shelf_id) {
      const shelf = (
        await this.query("SELECT store_id FROM retailvision.shelves WHERE shelf_id=$1", [
          filters.shelf_id,
        ])
      )[0];
      if (!shelf) throw new RetrievalError(404, "SCOPE_NOT_FOUND", "Shelf does not exist.");
      if (filters.store_id && shelf.store_id !== filters.store_id)
        throw new RetrievalError(
          400,
          "SCOPE_MISMATCH",
          "Shelf does not belong to the requested store.",
        );
    }
    if (
      !filters.store_id &&
      !filters.shelf_id &&
      filters.stock_status === "any" &&
      !filters.active_promotions_only
    ) {
      return (
        await this.query("SELECT product_id FROM retailvision.products ORDER BY product_id")
      ).map((r) => z.string().parse(r.product_id));
    }
    const rows = await this.query(
      `SELECT DISTINCT pl.product_id ${joins} WHERE $1::boolean AND ${scope} ORDER BY pl.product_id`,
      [
        true,
        filters.store_id ?? null,
        filters.shelf_id ?? null,
        filters.stock_status,
        filters.active_promotions_only,
        context.as_of_date,
      ],
    );
    return rows.map((r) => z.string().parse(r.product_id));
  }
  async hydrate(ids: string[], filters: Filters, context: Context): Promise<Map<string, Evidence>> {
    const products = z
      .array(productSchema)
      .parse(
        await this.query("SELECT * FROM retailvision.products WHERE product_id=ANY($1::text[])", [
          ids,
        ]),
      );
    const rows = await this.query(
      `SELECT pl.product_id, pl.placement_id, pl.store_id, st.store_name,
      pl.shelf_id, sh.shelf_name, i.stock, i.reorder_level, i.max_stock,
      (i.stock<i.reorder_level) AS low_stock,
      CASE WHEN i.inventory_id IS NOT NULL THEN GREATEST(i.reorder_level-i.stock,0) END AS stock_deficit,
      s.units_sold_7d, s.units_sold_30d, pr.base_price::text, pr.current_price::text, pr.currency,
      CASE WHEN promo.promotion_id IS NULL THEN NULL ELSE jsonb_build_object(
        'promotion_id',promo.promotion_id,'promotion_name',promo.promotion_name,
        'promotion_type',promo.promotion_type,'discount_percentage',promo.discount_percentage,
        'start_date',promo.start_date::text,'end_date',promo.end_date::text,
        'active',$6::date BETWEEN promo.start_date AND promo.end_date,'is_synthetic',promo.is_synthetic) END AS promotion,
      pl.is_synthetic ${joins}
      JOIN retailvision.stores st ON st.store_id=pl.store_id
      JOIN retailvision.shelves sh ON sh.shelf_id=pl.shelf_id
      LEFT JOIN retailvision.sales s ON s.product_id=pl.product_id AND s.store_id=pl.store_id
      LEFT JOIN retailvision.prices pr ON pr.product_id=pl.product_id AND pr.store_id=pl.store_id
      WHERE pl.product_id=ANY($1::text[]) AND ${scope} ORDER BY pl.product_id, pl.store_id`,
      [
        ids,
        filters.store_id ?? null,
        filters.shelf_id ?? null,
        filters.stock_status,
        filters.active_promotions_only,
        context.as_of_date,
      ],
    );
    const retail = z.array(retailSchema).parse(rows);
    const suppliers = z.array(supplierSchema.extend({ product_id: z.string() })).parse(
      await this.query(
        `SELECT ps.product_id,s.* FROM retailvision.product_suppliers ps JOIN retailvision.suppliers s USING(supplier_id)
       WHERE ps.product_id=ANY($1::text[])`,
        [ids],
      ),
    );
    return new Map(
      products.map((product) => {
        const assigned = suppliers.find((s) => s.product_id === product.product_id);
        return [
          product.product_id,
          {
            product,
            retail: retail.filter((r) => r.product_id === product.product_id),
            supplier: assigned ? supplierSchema.parse(assigned) : null,
          },
        ];
      }),
    );
  }
}
