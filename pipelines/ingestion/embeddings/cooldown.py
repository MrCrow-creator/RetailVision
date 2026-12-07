import math
from datetime import UTC, datetime

from ..openfoodfacts.storage import atomic_json, read_json


def retry_time(value):
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if result.tzinfo is None:
            raise ValueError("Timezone required")
        # Round up, never retry a fraction of a second earlier than requested.
        return datetime.fromtimestamp(math.ceil(result.timestamp()), UTC)
    except (ValueError, TypeError, AttributeError, OverflowError):
        raise ValueError("Invalid persisted cooldown timestamp; refusing provider calls") from None


def load_cooldown(data_dir, model):
    deadlines = []
    path = data_dir / "embeddings/provider_cooldown.json"
    if path.exists():
        saved = read_json(path)
        if saved.get("model") == model:
            deadlines.append(retry_time(saved["retry_not_before"]))
    legacy = data_dir / "reports/embedding_generation.json"
    if legacy.exists():
        saved = read_json(legacy)
        if saved.get("model") == model:
            for error in saved.get("progress", {}).get("errors", []):
                if error.get("retry_not_before"):
                    deadlines.append(retry_time(error["retry_not_before"]))
    return {"model": model, "retry_not_before": max(deadlines).isoformat()} if deadlines else None


def save_cooldown(data_dir, value):
    previous = load_cooldown(data_dir, value["model"])
    if previous and retry_time(previous["retry_not_before"]) > retry_time(
        value["retry_not_before"]
    ):
        value = previous
    else:
        value = {
            "model": value["model"],
            "retry_not_before": retry_time(value["retry_not_before"]).isoformat(),
        }
    path = data_dir / "embeddings/provider_cooldown.json"
    if not path.exists() or read_json(path) != value:
        atomic_json(path, value)
    return value
