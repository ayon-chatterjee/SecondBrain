// Graph visual + physics config, shared by every graph view.

import type { ExploreEdgeKind } from "../../shared/types";
import { projectColor, projectOf } from "../lib/projectColors";
import { entityTypeColor } from "../components/EntityChip";
import type { GNode, GLink, ColorMode, ColorGroup } from "./types";

export const ACCENT = "#c96f3f";

export const TYPE_COLOR: Record<string, string> = {
  note: "#c96f3f",
  web: "#3f7fc9",
  youtube: "#c0413a",
};

/** Palette offered when the user adds a custom color group. */
export const GROUP_SWATCHES = [
  "#c96f3f", // terracotta
  "#3f8fa3", // teal
  "#7f9a55", // olive
  "#9163b6", // plum
  "#d99a3c", // amber
  "#c05f97", // orchid
  "#4f7fc9", // cornflower
  "#c25563", // rose
];

export type EdgeKindAll = ExploreEdgeKind | "tag";

export const EDGE_STYLE: Record<EdgeKindAll, { color: string; dash: number[] | null; label: string }> = {
  explicit: { color: "rgba(120,110,95,0.55)", dash: null, label: "links to" },
  semantic: { color: "rgba(201,111,63,0.5)", dash: [3, 3], label: "related (AI)" },
  mentions: { color: "rgba(120,150,90,0.5)", dash: [1, 2], label: "mentions" },
  cooccurs: { color: "rgba(150,110,190,0.45)", dash: [2, 2], label: "appears with" },
  project: { color: "rgba(120,120,120,0.3)", dash: [4, 4], label: "same project" },
  tag: { color: "rgba(150,140,120,0.35)", dash: [1, 3], label: "tagged" },
};

export const EDGE_KINDS: EdgeKindAll[] = ["explicit", "semantic", "mentions", "cooccurs", "project", "tag"];

/** Per-kind preferred link distance (Phase-1 note: mentions 40 · explicit 60 ·
 *  co-occur 70 · semantic 90). Tag + project sit in gentle mid-range. */
export function linkDistance(kind: EdgeKindAll): number {
  switch (kind) {
    case "mentions":
      return 40;
    case "explicit":
      return 60;
    case "cooccurs":
      return 70;
    case "semantic":
      return 90;
    case "tag":
      return 55;
    case "project":
      return 80;
    default:
      return 60;
  }
}

/** Rendered radius of a node (also used for collision + label offset). */
export function nodeRadius(n: GNode): number {
  if (n.kind === "query") return 8;
  if (n.kind === "tag") return 3.5;
  if (n.kind === "entity") return 4 + Math.min(3, (n.degree || 0) * 0.5);
  return 4 + Math.min(5, (n.degree || 0) * 1.1);
}

/**
 * The base color of a node before search-dimming, honoring (in priority order):
 * custom color groups (first match wins) → colorMode (type/project/tag) → kind
 * default. Query is always accent; entities keep their type hue; tags are a
 * muted neutral (they render hollow anyway).
 */
export function nodeColor(n: GNode, mode: ColorMode, groups: ColorGroup[]): string {
  if (n.kind === "query") return ACCENT;
  if (n.kind === "tag") return "#8a8172";

  // Custom groups apply to note nodes (match on title/tags/project).
  if (n.kind === "note") {
    for (const g of groups) {
      if (nodeMatchesText(n, g.query)) return g.color;
    }
  }
  if (n.kind === "entity") return entityTypeColor(n.entityType);

  if (mode === "project") return projectColor(projectOf(n.folder));
  if (mode === "tag") {
    const first = n.tags && n.tags[0];
    return first ? projectColor(first) : "#8a8172";
  }
  return TYPE_COLOR[n.noteType || "note"] || ACCENT;
}

/** Case-insensitive match of a note node against free text (title/tags/project/type). */
export function nodeMatchesText(n: GNode, raw: string): boolean {
  const q = raw.trim().toLowerCase();
  if (!q) return false;
  if (n.title.toLowerCase().includes(q)) return true;
  if (n.tags?.some((t) => t.toLowerCase().includes(q))) return true;
  if (n.folder && projectOf(n.folder).toLowerCase().includes(q)) return true;
  if (n.noteType && n.noteType.toLowerCase().includes(q)) return true;
  if (n.entityType && n.entityType.toLowerCase().includes(q)) return true;
  return false;
}

/** Build the adjacency map used for hover dimming + neighbor-edge highlight. */
export function buildNeighbors(links: GLink[]): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  const idOf = (e: string | GNode) => (typeof e === "string" ? e : e.id);
  for (const l of links) {
    const s = idOf(l.source);
    const t = idOf(l.target);
    if (!m.has(s)) m.set(s, new Set());
    if (!m.has(t)) m.set(t, new Set());
    m.get(s)!.add(t);
    m.get(t)!.add(s);
  }
  return m;
}

/**
 * Degree-percentile importance per node (0..1), for label level-of-detail:
 * high-degree hubs keep their labels at lower zoom.
 */
export function buildImportance(nodes: GNode[]): Map<string, number> {
  const sorted = [...nodes].sort((a, b) => (a.degree || 0) - (b.degree || 0));
  const m = new Map<string, number>();
  const n = sorted.length || 1;
  sorted.forEach((node, i) => m.set(node.id, i / n));
  return m;
}
