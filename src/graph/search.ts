// Search-that-filters logic, shared by both graphs. Pure functions: compute the
// set of matching node ids and an ordered hit list for Enter-cycling. Never
// mutates graph data — dimming happens in the painters via matchIds.

import { nodeMatchesText } from "./config";
import type { GNode } from "./types";

/** All node ids whose title/tags/project/type/entity name match the query. */
export function matchNodeIds(nodes: GNode[], query: string): Set<string> {
  const q = query.trim().toLowerCase();
  const out = new Set<string>();
  if (!q) return out;
  for (const n of nodes) {
    if (n.kind === "query") continue;
    if (n.title.toLowerCase().includes(q) || nodeMatchesText(n, q)) out.add(n.id);
  }
  return out;
}

/** Ordered hit ids for Enter-cycling — matches, most-connected first. */
export function orderedHits(nodes: GNode[], matchIds: Set<string>): string[] {
  return nodes
    .filter((n) => matchIds.has(n.id))
    .sort((a, b) => (b.degree || 0) - (a.degree || 0))
    .map((n) => n.id);
}
