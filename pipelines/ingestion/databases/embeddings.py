import hashlib
from uuid import NAMESPACE_URL, uuid5

from ..openfoodfacts.storage import canonical, digest, fingerprint

DOCUMENTATION_URL = "https://ai.google.dev/gemini-api/docs/embeddings"
PREPROCESSING_VERSION = "gemini2-document-image-v1"


def point_id(product_id: str) -> str:
    # Qdrant only accepts uint64/UUID addresses. This adapter is NOT a replacement product ID.
    return str(uuid5(NAMESPACE_URL, f"https://retailvision.local/products/{product_id}"))


def payload(product, snapshot_id, settings):
    return {
        "product_id": product.product_id,
        "barcode": product.barcode,
        "product_name": product.product_name,
        "brands": product.brand_normalized,
        "categories": product.category_normalized,
        "source": product.source,
        "image_valid": product.image_valid,
        "image_path": product.image_path,
        "nutrition_review_required": product.nutrition_review_required,
        "snapshot_id": snapshot_id,
        "embedding_model": settings.gemini_embedding_model,
        "embedding_dimension": settings.embedding_dimension,
    }


def prepare(snapshot, settings, data_dir):
    jobs = []
    for product in snapshot.products:
        text = f"title: {product.product_name} | text: {product.search_text}"
        inputs = [("text", hashlib.sha256(text.encode()).hexdigest(), {"text": text})]
        if product.image_valid and product.image_format in {"JPEG", "PNG"}:
            image = (data_dir / product.image_path).resolve()
            if not image.is_relative_to(data_dir.resolve()) or not image.is_file():
                raise ValueError(f"Image missing or unsafe: {product.product_id}")
            if digest(image) != product.image_sha256:
                raise ValueError(f"Image checksum changed: {product.product_id}")
            inputs.append(
                (
                    "image",
                    product.image_sha256,
                    {
                        "image_path": product.image_path,
                        "mime_type": "image/jpeg"
                        if product.image_format == "JPEG"
                        else "image/png",
                    },
                )
            )
        for modality, checksum, content in inputs:
            contract = {
                "product_id": product.product_id,
                "modality": modality,
                "source_sha256": checksum,
                "model": settings.gemini_embedding_model,
                "dimension": settings.embedding_dimension,
                "preprocessing": PREPROCESSING_VERSION,
            }
            jobs.append(
                {
                    **contract,
                    **content,
                    "cache_key": fingerprint(contract),
                    "point_id": point_id(product.product_id),
                    "vector_name": modality,
                    "status": "pending",
                    "inputs_per_embedding": 1,
                }
            )
    content = "".join(canonical(job) + "\n" for job in jobs).encode("utf-8")
    return content, {
        "model": settings.gemini_embedding_model,
        "dimension": settings.embedding_dimension,
        "documentation": DOCUMENTATION_URL,
        "text_jobs": sum(j["modality"] == "text" for j in jobs),
        "image_jobs": sum(j["modality"] == "image" for j in jobs),
        "provider_calls": 0,
        "manifest_sha256": hashlib.sha256(content).hexdigest(),
        "provider_max_images_per_request": 6,
        "text_input_token_limit": 8192,
        "note": (
            "Preparation only: future workers enforce token limits, caching, retries and quotas."
        ),
    }
