CREATE SCHEMA IF NOT EXISTS retailvision;
SET LOCAL search_path TO retailvision, public;

CREATE TABLE products (
 product_id text PRIMARY KEY, barcode text NOT NULL UNIQUE,
 product_name text NOT NULL CHECK (length(trim(product_name)) > 0),
 brand text NOT NULL, category text NOT NULL, ingredients text NOT NULL,
 nutrition jsonb NOT NULL CHECK (jsonb_typeof(nutrition) = 'object'),
 nutrition_basis text NOT NULL, nutrition_source text NOT NULL,
 country text NOT NULL, packaging text NOT NULL, image_url text NOT NULL,
 image_path text NOT NULL, quantity text NOT NULL, serving_size text NOT NULL,
 categories_tags jsonb NOT NULL, brands_tags jsonb NOT NULL, countries_tags jsonb NOT NULL,
 labels jsonb NOT NULL, allergens jsonb NOT NULL, barcode_checksum_valid boolean NOT NULL,
 image_status text NOT NULL, data_quality_score numeric(5,4) NOT NULL CHECK (data_quality_score BETWEEN 0 AND 1),
 source text NOT NULL, source_product_url text NOT NULL, source_values jsonb NOT NULL,
 product_name_normalized text NOT NULL, brand_normalized jsonb NOT NULL,
 category_normalized jsonb NOT NULL, country_normalized jsonb NOT NULL,
 quantity_normalized text NOT NULL, search_text text NOT NULL CHECK (length(trim(search_text)) > 0),
 missing_value_reasons jsonb NOT NULL, normalization_issues jsonb NOT NULL,
 nutrition_review_required boolean NOT NULL, image_available boolean NOT NULL,
 image_valid boolean NOT NULL, image_format text NOT NULL, image_width integer, image_height integer,
 image_size_bytes bigint, image_sha256 text NOT NULL, image_validation_status text NOT NULL,
 CHECK (barcode ~ '^[0-9]{8,14}$' AND product_id = 'OFF_' || barcode),
 CHECK (image_width IS NULL OR image_width > 0), CHECK (image_height IS NULL OR image_height > 0),
 CHECK (image_size_bytes IS NULL OR image_size_bytes >= 0),
 CHECK (NOT image_valid OR (image_available AND image_path <> '' AND image_validation_status = 'valid'))
);
CREATE TABLE categories (category_id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE brands (brand_id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE product_categories (
 product_id text REFERENCES products, category_id text REFERENCES categories,
 PRIMARY KEY (product_id, category_id)
);
CREATE TABLE product_brands (
 product_id text REFERENCES products, brand_id text REFERENCES brands,
 PRIMARY KEY (product_id, brand_id)
);
CREATE TABLE stores (
 store_id text PRIMARY KEY, store_name text NOT NULL, city text NOT NULL, region text NOT NULL,
 store_type text NOT NULL, is_synthetic boolean NOT NULL CHECK (is_synthetic)
);
CREATE TABLE shelves (
 shelf_id text PRIMARY KEY, store_id text NOT NULL REFERENCES stores, shelf_name text NOT NULL,
 aisle integer NOT NULL CHECK (aisle > 0), category text NOT NULL,
 capacity integer NOT NULL CHECK (capacity > 0), is_synthetic boolean NOT NULL CHECK (is_synthetic),
 UNIQUE (shelf_id, store_id)
);
CREATE TABLE suppliers (
 supplier_id text PRIMARY KEY, supplier_name text NOT NULL, region text NOT NULL,
 is_synthetic boolean NOT NULL CHECK (is_synthetic)
);
CREATE TABLE promotions (
 promotion_id text PRIMARY KEY, promotion_name text NOT NULL,
 promotion_type text NOT NULL CHECK (promotion_type IN ('PERCENTAGE_DISCOUNT','CLEARANCE','SEASONAL')),
 discount_percentage integer NOT NULL CHECK (discount_percentage > 0 AND discount_percentage <= 35),
 start_date date NOT NULL, end_date date NOT NULL CHECK (start_date < end_date),
 is_synthetic boolean NOT NULL CHECK (is_synthetic)
);
CREATE TABLE placements (
 placement_id text PRIMARY KEY, product_id text NOT NULL REFERENCES products,
 store_id text NOT NULL REFERENCES stores, shelf_id text NOT NULL,
 facings integer NOT NULL CHECK (facings BETWEEN 1 AND 4),
 shelf_position integer NOT NULL CHECK (shelf_position > 0),
 is_synthetic boolean NOT NULL CHECK (is_synthetic),
 FOREIGN KEY (shelf_id, store_id) REFERENCES shelves (shelf_id, store_id),
 UNIQUE (product_id, store_id), UNIQUE (shelf_id, shelf_position),
 UNIQUE (placement_id, product_id, store_id, shelf_id)
);
CREATE TABLE inventory (
 inventory_id text PRIMARY KEY, placement_id text NOT NULL UNIQUE,
 product_id text NOT NULL, store_id text NOT NULL, shelf_id text NOT NULL,
 stock integer NOT NULL CHECK (stock >= 0), reorder_level integer NOT NULL CHECK (reorder_level > 0),
 max_stock integer NOT NULL CHECK (max_stock > 0 AND stock <= max_stock AND reorder_level < max_stock),
 is_synthetic boolean NOT NULL CHECK (is_synthetic),
 FOREIGN KEY (placement_id, product_id, store_id, shelf_id)
 REFERENCES placements (placement_id, product_id, store_id, shelf_id)
);
CREATE TABLE sales (
 product_id text NOT NULL, store_id text NOT NULL, units_sold_7d integer NOT NULL CHECK (units_sold_7d >= 0),
 units_sold_30d integer NOT NULL CHECK (units_sold_30d >= units_sold_7d),
 is_synthetic boolean NOT NULL CHECK (is_synthetic), PRIMARY KEY (product_id, store_id),
 FOREIGN KEY (product_id, store_id) REFERENCES placements (product_id, store_id)
);
CREATE TABLE prices (
 product_id text NOT NULL, store_id text NOT NULL,
 base_price numeric(8,2) NOT NULL CHECK (base_price > 0),
 current_price numeric(8,2) NOT NULL CHECK (current_price > 0 AND current_price <= base_price),
 currency text NOT NULL CHECK (currency = 'INR'), is_synthetic boolean NOT NULL CHECK (is_synthetic),
 PRIMARY KEY (product_id, store_id),
 FOREIGN KEY (product_id, store_id) REFERENCES placements (product_id, store_id)
);
CREATE TABLE product_suppliers (
 product_id text PRIMARY KEY REFERENCES products, supplier_id text NOT NULL REFERENCES suppliers,
 is_synthetic boolean NOT NULL CHECK (is_synthetic)
);
CREATE TABLE product_promotions (
 placement_id text PRIMARY KEY, product_id text NOT NULL, store_id text NOT NULL, shelf_id text NOT NULL,
 promotion_id text NOT NULL REFERENCES promotions, is_synthetic boolean NOT NULL CHECK (is_synthetic),
 FOREIGN KEY (placement_id, product_id, store_id, shelf_id)
 REFERENCES placements (placement_id, product_id, store_id, shelf_id)
);
CREATE TABLE dataset_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), snapshot_id text NOT NULL,
 metadata jsonb NOT NULL, loaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_search_idx ON products USING gin (to_tsvector('simple', search_text));
CREATE INDEX products_categories_idx ON products USING gin (category_normalized);
CREATE INDEX product_categories_reverse_idx ON product_categories (category_id);
CREATE INDEX product_brands_reverse_idx ON product_brands (brand_id);
CREATE INDEX shelves_store_idx ON shelves (store_id);
CREATE INDEX placements_shelf_idx ON placements (shelf_id);
CREATE INDEX placements_store_idx ON placements (store_id);
CREATE INDEX inventory_low_stock_idx ON inventory (store_id, product_id) WHERE stock < reorder_level;
CREATE INDEX product_suppliers_supplier_idx ON product_suppliers (supplier_id);
CREATE INDEX product_promotions_promotion_idx ON product_promotions (promotion_id, store_id);
CREATE INDEX promotions_dates_idx ON promotions (start_date, end_date);
