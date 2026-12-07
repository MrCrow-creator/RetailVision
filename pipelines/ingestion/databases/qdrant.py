import time

import httpx

from .embeddings import payload, point_id
from .neo4j import chunks

INDEXES = {
    "product_id": "keyword",
    "barcode": "keyword",
    "brands": "keyword",
    "categories": "keyword",
    "source": "keyword",
    "snapshot_id": "keyword",
    "image_valid": "bool",
    "nutrition_review_required": "bool",
    "embedding_model": "keyword",
    "embedding_dimension": "integer",
}


class Qdrant:
    def __init__(self, settings):
        self.settings = settings
        self.path = f"/collections/{settings.qdrant_collection}"
        self.client = httpx.Client(
            base_url=settings.qdrant_url.rstrip("/"),
            headers={"api-key": settings.qdrant_api_key.get_secret_value()},
            timeout=settings.db_timeout_seconds,
        )

    def request(self, method, path, body=None, allow_missing=False):
        for attempt in range(3):
            try:
                response = self.client.request(method, path, json=body)
                if response.status_code == 404 and allow_missing:
                    return None
                if response.status_code in {429, 502, 503, 504} and attempt < 2:
                    time.sleep(2**attempt)
                    continue
                if not response.is_success:
                    raise ValueError(f"Qdrant request failed: HTTP {response.status_code}")
                return response.json().get("result", {})
            except httpx.TransportError:
                if attempt == 2:
                    raise ValueError("Qdrant connection failed or timed out") from None
                time.sleep(2**attempt)
        raise ValueError("Qdrant request retry limit reached")

    def points(self):
        points, offset = [], None
        while True:
            result = self.request(
                "POST",
                self.path + "/points/scroll",
                {
                    "limit": 256,
                    "offset": offset,
                    "with_payload": True,
                    "with_vector": True,
                },
            )
            points.extend(result["points"])
            offset = result.get("next_page_offset")
            if offset is None:
                return points

    def setup(self, validate_only):
        info = self.request("GET", self.path, allow_missing=True)
        expected = {
            name: {"size": self.settings.embedding_dimension, "distance": "Cosine"}
            for name in ("text", "image")
        }
        if info is None:
            if validate_only:
                raise ValueError("Qdrant collection does not exist")
            self.request("PUT", self.path, {"vectors": expected})
            info = self.request("GET", self.path)
        vectors = info["config"]["params"]["vectors"]
        if set(vectors) != set(expected) or any(
            vectors[name]["size"] != spec["size"] or vectors[name]["distance"] != spec["distance"]
            for name, spec in expected.items()
        ):
            raise ValueError("Qdrant vector configuration mismatch; collection was not recreated")
        for field, kind in INDEXES.items():
            found = info.get("payload_schema", {}).get(field)
            if found:
                if found["data_type"] != kind:
                    raise ValueError(f"Qdrant payload index type mismatch: {field}")
            elif validate_only:
                raise ValueError(f"Missing Qdrant payload index: {field}")
            else:
                self.request(
                    "PUT",
                    self.path + "/index?wait=true",
                    {"field_name": field, "field_schema": kind},
                )
        return expected

    def run(self, snapshot, validate_only=False):
        vector_config = self.setup(validate_only)
        expected = {
            point_id(p.product_id): payload(p, snapshot.snapshot_id, self.settings)
            for p in snapshot.products
        }
        existing = self.points()
        self.verify_payloads(existing, expected, require_all=validate_only)
        if not validate_only:
            present = {point["id"] for point in existing}
            missing = [
                {"id": key, "payload": values, "vector": {}}
                for key, values in expected.items()
                if key not in present
            ]
            # Never upsert existing points: upsert with empty vectors would erase later embeddings.
            for batch in chunks(missing, 250):
                self.request(
                    "PUT",
                    self.path + "/points?wait=true",
                    {"points": batch, "update_mode": "insert_only"},
                )
            existing = self.points()
            self.verify_payloads(existing, expected, require_all=True)
        final = self.request("GET", self.path)
        if any(
            final["payload_schema"].get(field, {}).get("data_type") != kind
            for field, kind in INDEXES.items()
        ):
            raise ValueError("Qdrant payload indexing verification failed")
        return {
            "collection": self.settings.qdrant_collection,
            "points": len(existing),
            "vector_configuration": vector_config,
            "payload_indexes": INDEXES,
            "populated_vectors": {
                name: sum(bool(point.get("vector", {}).get(name)) for point in existing)
                for name in vector_config
            },
            "payload_matches_source": True,
        }

    @staticmethod
    def verify_payloads(points, expected, require_all):
        actual_ids = {point["id"] for point in points}
        if len(actual_ids) != len(points) or not actual_ids <= expected.keys():
            raise ValueError("Qdrant contains unexpected or duplicate product point addresses")
        if require_all and actual_ids != expected.keys():
            raise ValueError("Qdrant product point count/identity mismatch")
        for point in points:
            if any(
                point.get("payload", {}).get(key) != value
                for key, value in expected[point["id"]].items()
            ):
                raise ValueError(
                    "Qdrant payload/model/snapshot mismatch; existing points preserved"
                )


def run(settings, snapshot, validate_only=False):
    service = Qdrant(settings)
    try:
        return service.run(snapshot, validate_only)
    finally:
        service.client.close()
