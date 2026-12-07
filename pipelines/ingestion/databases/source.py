from dataclasses import dataclass
from pathlib import Path

from ..openfoodfacts.storage import digest, fingerprint, read_json
from ..retail.config import RetailSettings
from ..retail.data import load_products, read_tables
from ..retail.schema import TABLES
from ..retail.validation import validate


@dataclass
class Snapshot:
    products: list
    retail: dict
    metadata: dict
    files: dict[Path, str]
    snapshot_id: str

    def unchanged(self):
        if any(digest(path) != checksum for path, checksum in self.files.items()):
            raise ValueError("Source data changed during database loading")


def load_snapshot(data_dir: Path) -> Snapshot:
    master = data_dir / "processed/product_master_canonical.csv"
    canonical_report = data_dir / "reports/product_master_canonical_quality.json"
    products, master_hash = load_products(master, canonical_report)
    directory = data_dir / "synthetic"
    metadata_path = directory / "metadata.json"
    metadata = read_json(metadata_path)
    if metadata["input_product_master_sha256"] != master_hash:
        raise ValueError("Synthetic data refers to a different Product Master version")
    if set(metadata["files"]) != {f"{name}.csv" for name in TABLES}:
        raise ValueError("Synthetic file manifest does not match table contract")
    files = {
        master: master_hash,
        metadata_path: digest(metadata_path),
        canonical_report: digest(canonical_report),
    }
    for name, checksum in metadata["files"].items():
        path = directory / name
        if digest(path) != checksum:
            raise ValueError(f"Source checksum mismatch: {name}")
        files[path] = checksum
    report_path = data_dir / "reports/synthetic_retail_quality.json"
    report = read_json(report_path)
    if report["metadata_sha256"] != files[metadata_path]:
        raise ValueError("Synthetic report/metadata mismatch")
    files[report_path] = digest(report_path)
    raw = read_tables(directory)
    result = validate(raw, products, RetailSettings(_env_file=None, **metadata["configuration"]))
    if result["counts"] != report["counts"]:
        raise ValueError("Synthetic report counts disagree with CSVs")
    retail = {
        name: [TABLES[name].model_validate(row).model_dump() for row in rows]
        for name, rows in raw.items()
    }
    snapshot = Snapshot(
        products,
        retail,
        metadata,
        files,
        fingerprint(
            {
                "products": master_hash,
                "retail": metadata["files"],
                "generation": metadata["generation_id"],
            }
        ),
    )
    snapshot.unchanged()
    return snapshot


def sql_rows(snapshot: Snapshot) -> dict[str, list[dict]]:
    products = [p.model_dump() for p in snapshot.products]
    categories = sorted({tag for p in snapshot.products for tag in p.category_normalized})
    brands = sorted({tag for p in snapshot.products for tag in p.brand_normalized})
    rows = {
        "products": products,
        "categories": [{"category_id": tag, "name": tag} for tag in categories],
        "brands": [{"brand_id": tag, "name": tag} for tag in brands],
        "product_categories": [
            {"product_id": p.product_id, "category_id": tag}
            for p in snapshot.products
            for tag in p.category_normalized
        ],
        "product_brands": [
            {"product_id": p.product_id, "brand_id": tag}
            for p in snapshot.products
            for tag in p.brand_normalized
        ],
    }
    # Parents first, then relations. All operational provenance remains explicitly synthetic.
    for name in (
        "stores",
        "shelves",
        "suppliers",
        "promotions",
        "placements",
        "inventory",
        "sales",
        "prices",
        "product_suppliers",
        "product_promotions",
    ):
        rows[name] = [dict(row, is_synthetic=True) for row in snapshot.retail[name]]
    return rows
