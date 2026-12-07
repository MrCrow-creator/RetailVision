from collections import defaultdict

from ..databases.embeddings import payload
from ..databases.qdrant import Qdrant
from .models import marker, same_vector, vector_values


class VectorSink:
    def __init__(self, settings, snapshot):
        self.service = Qdrant(settings)
        self.expected = {
            p.product_id: payload(p, snapshot.snapshot_id, settings) for p in snapshot.products
        }

    def close(self):
        self.service.client.close()

    def setup(self):
        self.service.setup(validate_only=True)

    def fetch(self, jobs):
        expected = {job["point_id"]: self.expected[job["product_id"]] for job in jobs}
        points = self.service.request(
            "POST",
            self.service.path + "/points",
            {
                "ids": list(expected),
                "with_payload": True,
                "with_vector": True,
            },
        )
        self.service.verify_payloads(points, expected, require_all=True)
        return {point["id"]: point for point in points}

    def upload(self, jobs, cache):
        points = self.fetch(jobs)
        updates, markers = {}, defaultdict(dict)
        for job in jobs:
            point = points[job["point_id"]]
            values = cache.get(job)["vector"]
            remote = point.get("vector", {}).get(job["vector_name"])
            claimed = point["payload"].get(marker(job))
            if claimed not in (None, job["cache_key"]):
                raise ValueError("Existing vector has a different source cache key")
            if remote is not None:
                vector_values(remote, job["dimension"])
                if not same_vector(remote, values):
                    raise ValueError("Existing Qdrant vector conflicts with durable cache")
            else:
                updates.setdefault(job["point_id"], {})[job["vector_name"]] = values
            markers[job["point_id"]][marker(job)] = job["cache_key"]
        if updates:
            # UpdateVectors preserves other named vectors and never replaces point payloads.
            self.service.request(
                "PUT",
                self.service.path + "/points/vectors?wait=true",
                {
                    "points": [{"id": key, "vector": vectors} for key, vectors in updates.items()],
                },
            )
        written = self.fetch(jobs)
        for job in jobs:
            remote = written[job["point_id"]].get("vector", {}).get(job["vector_name"])
            vector_values(remote, job["dimension"])
            if not same_vector(remote, cache.get(job)["vector"]):
                raise ValueError("Qdrant vector read-back verification failed")
        for key, fields in markers.items():
            if any(written[key]["payload"].get(field) != value for field, value in fields.items()):
                self.service.request(
                    "POST",
                    self.service.path + "/points/payload?wait=true",
                    {
                        "points": [key],
                        "payload": fields,
                    },
                )
        verified = self.fetch(jobs)
        for job in jobs:
            if verified[job["point_id"]]["payload"].get(marker(job)) != job["cache_key"]:
                raise ValueError("Qdrant embedding provenance marker was not persisted")
        cache.status(jobs, "uploaded")
