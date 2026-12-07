import type { Channel } from "./schemas.js";

export function rankCandidates(channels: Channel[], topK: number) {
  const ranked = new Map<
    string,
    {
      product_id: string;
      score: number;
      matches: {
        channel: string;
        query_modality: Channel["query_modality"];
        target_modality: Channel["target_modality"];
        rank: number;
        cosine_similarity: number;
        point_id: string;
      }[];
    }
  >();
  for (const channel of channels) {
    const seen = new Set<string>();
    channel.hits.forEach((hit, index) => {
      const pid = hit.payload.product_id as string;
      if (seen.has(pid)) return;
      seen.add(pid);
      const candidate = ranked.get(pid) ?? { product_id: pid, score: 0, matches: [] };
      candidate.score += channel.weight / (60 + index + 1);
      candidate.matches.push({
        channel: channel.name,
        query_modality: channel.query_modality,
        target_modality: channel.target_modality,
        rank: index + 1,
        cosine_similarity: hit.score,
        point_id: hit.id,
      });
      ranked.set(pid, candidate);
    });
  }
  return [...ranked.values()]
    .sort((a, b) => b.score - a.score || a.product_id.localeCompare(b.product_id))
    .slice(0, topK);
}
