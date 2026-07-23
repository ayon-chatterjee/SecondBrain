// Ranking — the blend behind /api/explore results.
//
// Combines five signals into one score, keeping every component so we can build
// a human "why" string. Signals:
//   - semantic  : cosine similarity of the query to the note vector (AI)
//   - lexical   : normalized minisearch relevance
//   - backlinks : how many notes link to this one (normalized)
//   - pagerank  : graph importance over explicit + semantic edges
//   - recency   : exponential decay on `modified` (half-life 90 days)
//   - frequency : lexical term hits + matched-entity mention counts (normalized)
//
// Keyless / quota-paused: the semantic weight is redistributed onto lexical,
// backlinks, and pagerank so results still rank sensibly and every "why" stays
// honest about which signals were used.

import type { GraphEdge, ScoreComponents } from "../shared/types.ts";

export interface RankWeights {
  semantic: number;
  lexical: number;
  backlinks: number;
  pagerank: number;
  recency: number;
  frequency: number;
}

// Defaults per the spec (frequency added as a light extra signal). These are
// normalized at blend time, so the absolute sum need not be 1.
export const DEFAULT_WEIGHTS: RankWeights = {
  semantic: 0.4,
  lexical: 0.2,
  backlinks: 0.15,
  pagerank: 0.15,
  recency: 0.1,
  frequency: 0.1,
};

const HALF_LIFE_DAYS = 90;
const MS_PER_DAY = 86_400_000;

/** Exponential recency decay in [0,1]. Missing dates → neutral 0.5. */
export function recencyScore(modifiedIso: string | undefined, now = Date.now()): number {
  if (!modifiedIso) return 0.5;
  const t = Date.parse(modifiedIso);
  if (Number.isNaN(t)) return 0.5;
  const ageDays = Math.max(0, (now - t) / MS_PER_DAY);
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

/**
 * PageRank over an undirected-ish note graph built from explicit + semantic
 * edges. Semantic edges are weighted lower (they're softer signals). Returns a
 * map id → score already normalized to [0,1] by the max. Falls back to degree
 * centrality when the graph is tiny (< 3 nodes with edges).
 */
export function pageRank(
  nodeIds: string[],
  edges: GraphEdge[],
  opts: { damping?: number; iterations?: number; semanticWeight?: number } = {}
): Map<string, number> {
  const damping = opts.damping ?? 0.85;
  const iterations = opts.iterations ?? 30;
  const semW = opts.semanticWeight ?? 0.5;

  const ids = nodeIds.slice();
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const out = new Map<string, number>();
  if (n === 0) return out;

  // Weighted adjacency (treat edges as bidirectional so importance flows both ways).
  const adj: Array<Array<{ to: number; w: number }>> = Array.from({ length: n }, () => []);
  const outWeight = new Array(n).fill(0);
  const addDir = (a: number, b: number, w: number) => {
    adj[a].push({ to: b, w });
    outWeight[a] += w;
  };
  let edgeCount = 0;
  for (const e of edges) {
    const a = index.get(e.source);
    const b = index.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    const w = e.kind === "semantic" ? semW : 1;
    addDir(a, b, w);
    addDir(b, a, w);
    edgeCount++;
  }

  // Tiny graph → degree centrality fallback.
  if (edgeCount < 2) {
    const deg = new Array(n).fill(0);
    for (const e of edges) {
      const a = index.get(e.source);
      const b = index.get(e.target);
      if (a === undefined || b === undefined || a === b) continue;
      deg[a]++;
      deg[b]++;
    }
    const max = Math.max(1, ...deg);
    ids.forEach((id, i) => out.set(id, deg[i] / max));
    return out;
  }

  let rank = new Array(n).fill(1 / n);
  for (let iter = 0; iter < iterations; iter++) {
    const next = new Array(n).fill((1 - damping) / n);
    // Distribute dangling (no out-edges) mass uniformly.
    let dangling = 0;
    for (let i = 0; i < n; i++) if (outWeight[i] === 0) dangling += rank[i];
    const danglingShare = (damping * dangling) / n;
    for (let i = 0; i < n; i++) {
      if (outWeight[i] === 0) continue;
      const share = damping * rank[i];
      for (const { to, w } of adj[i]) {
        next[to] += (share * w) / outWeight[i];
      }
    }
    for (let i = 0; i < n; i++) next[i] += danglingShare;
    rank = next;
  }
  const max = Math.max(...rank) || 1;
  ids.forEach((id, i) => out.set(id, rank[i] / max));
  return out;
}

/** Min-max normalize a map's values into [0,1]. */
export function normalizeMap(m: Map<string, number>): Map<string, number> {
  const vals = [...m.values()];
  if (!vals.length) return new Map();
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min;
  const out = new Map<string, number>();
  for (const [k, v] of m) out.set(k, span === 0 ? (max > 0 ? 1 : 0) : (v - min) / span);
  return out;
}

/** Blend components into a single 0..1 score using (renormalized) weights.
 *  When AI is off, the semantic weight is redistributed proportionally onto
 *  lexical, backlinks and pagerank. */
export function blendScore(
  c: ScoreComponents,
  weights: RankWeights,
  aiEnabled: boolean
): number {
  const w = { ...weights };
  if (!aiEnabled) {
    const redistribute = w.semantic;
    w.semantic = 0;
    const base = w.lexical + w.backlinks + w.pagerank || 1;
    w.lexical += (redistribute * w.lexical) / base;
    w.backlinks += (redistribute * w.backlinks) / base;
    w.pagerank += (redistribute * w.pagerank) / base;
  }
  const total = w.semantic + w.lexical + w.backlinks + w.pagerank + w.recency + w.frequency || 1;
  const s =
    w.semantic * c.semantic +
    w.lexical * c.lexical +
    w.backlinks * c.backlinks +
    w.pagerank * c.pagerank +
    w.recency * c.recency +
    w.frequency * c.frequency;
  return s / total;
}

/** Friendly "updated …" phrase from a modified date. */
export function recencyPhrase(modifiedIso: string | undefined, now = Date.now()): string | null {
  if (!modifiedIso) return null;
  const t = Date.parse(modifiedIso);
  if (Number.isNaN(t)) return null;
  const days = Math.floor((now - t) / MS_PER_DAY);
  if (days <= 0) return "updated today";
  if (days === 1) return "updated yesterday";
  if (days < 7) return `updated ${days} days ago`;
  if (days < 14) return "updated last week";
  if (days < 45) return `updated ${Math.round(days / 7)} weeks ago`;
  if (days < 340) return `updated ${Math.round(days / 30)} months ago`;
  return "updated over a year ago";
}

export interface WhyInput {
  matchKinds: Array<"exact" | "semantic" | "entity">;
  components: ScoreComponents;
  backlinkCount: number;
  matchedEntities: string[]; // entity names this note shares with the query
  modifiedIso?: string;
  aiEnabled: boolean;
}

/**
 * Build the human "why" string from the strongest contributing signals. Kept
 * deterministic and honest (only mentions signals that actually fired), and
 * plain-spoken to match the app's voice. Exported for unit tests.
 */
export function buildWhy(input: WhyInput, now = Date.now()): string {
  const parts: string[] = [];
  const { components: c } = input;

  // Lead with the match nature.
  if (input.matchKinds.includes("exact")) {
    parts.push("Matches your words");
  }
  if (input.aiEnabled && (input.matchKinds.includes("semantic") || c.semantic >= 0.6)) {
    const pct = Math.round(c.semantic * 100);
    if (pct >= 55) parts.push(`Close meaning match (${pct}%)`);
  }
  if (input.matchedEntities.length) {
    const shown = input.matchedEntities.slice(0, 2).map((e) => `“${e}”`).join(" and ");
    parts.push(`mentions ${shown}`);
  }
  if (input.backlinkCount > 0) {
    parts.push(`linked from ${input.backlinkCount} ${input.backlinkCount === 1 ? "note" : "notes"}`);
  }
  if (c.pagerank >= 0.7 && input.backlinkCount === 0) {
    parts.push("a well-connected note");
  }
  const rec = recencyPhrase(input.modifiedIso, now);
  if (rec && c.recency >= 0.6) parts.push(rec);

  if (!parts.length) {
    // Fallback: still say something truthful.
    if (c.lexical > 0) parts.push("Matches your words");
    else parts.push("Related to your search");
  }
  // Capitalize first, join with middots.
  const joined = parts.join(" · ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
