from ..openfoodfacts.storage import fingerprint


def projection(rows):
    """Build the relationship plane from verified PostgreSQL rows, not operational numbers."""
    nodes, edges = {}, {}

    def node(label, identity, properties):
        key = f"{label}:{identity}"
        nodes.setdefault(label, []).append({"key": key, "id": identity, **properties})

    for row in rows["products"]:
        node(
            "Product",
            row["product_id"],
            {
                field: row[field]
                for field in (
                    "product_id",
                    "barcode",
                    "product_name",
                    "image_valid",
                    "nutrition_review_required",
                    "source",
                )
            },
        )
    for table, label, id_field, name_field in (
        ("categories", "Category", "category_id", "name"),
        ("brands", "Brand", "brand_id", "name"),
        ("stores", "Store", "store_id", "store_name"),
        ("shelves", "Shelf", "shelf_id", "shelf_name"),
        ("suppliers", "Supplier", "supplier_id", "supplier_name"),
        ("promotions", "Promotion", "promotion_id", "promotion_name"),
    ):
        nodes.setdefault(label, [])
        for row in rows[table]:
            props = {id_field: row[id_field], "name": row[name_field]}
            if table not in {"categories", "brands"}:
                props["is_synthetic"] = True
            if table == "shelves":
                props.update(store_id=row["store_id"], merchandising_category=row["category"])
            node(label, row[id_field], props)

    def edge(kind, left, right, context=None):
        context = context or {}
        edge_key = fingerprint([kind, left, right, context])
        edges.setdefault(kind, []).append(
            {"left": left, "right": right, "properties": {"edge_key": edge_key, **context}}
        )

    for row in rows["product_brands"]:
        edge("HAS_PRODUCT", f"Brand:{row['brand_id']}", f"Product:{row['product_id']}")
    for row in rows["product_categories"]:
        edge("BELONGS_TO", f"Product:{row['product_id']}", f"Category:{row['category_id']}")
    for row in rows["product_suppliers"]:
        edge(
            "SUPPLIES",
            f"Supplier:{row['supplier_id']}",
            f"Product:{row['product_id']}",
            {"is_synthetic": True},
        )
    for row in rows["shelves"]:
        edge(
            "LOCATED_IN",
            f"Shelf:{row['shelf_id']}",
            f"Store:{row['store_id']}",
            {"is_synthetic": True},
        )
    for table, kind, target, field in (
        ("placements", "LOCATED_ON", "Shelf", "shelf_id"),
        ("product_promotions", "HAS_PROMOTION", "Promotion", "promotion_id"),
    ):
        for row in rows[table]:
            context = {
                key: row[key] for key in ("placement_id", "store_id", "shelf_id", "is_synthetic")
            }
            edge(kind, f"Product:{row['product_id']}", f"{target}:{row[field]}", context)
    for kind in (
        "HAS_PRODUCT",
        "BELONGS_TO",
        "SUPPLIES",
        "LOCATED_IN",
        "LOCATED_ON",
        "HAS_PROMOTION",
    ):
        edges.setdefault(kind, [])
    return nodes, edges
