// Shared graph types — the common shape every graph view (whole-vault Graph,
// Explore query graph, MiniGraph, editor Neighborhood) speaks through the
// shared src/graph/ layer. A GraphKind node is a superset that covers plain
// notes, entity diamonds, the virtual query star, and tag rings.

import type { NoteType, EntityType, ExploreEdgeKind } from "../../shared/types";

/** The kind of thing a node represents on any canvas. */
export type NodeKind = "note" | "entity" | "query" | "tag";

/** A unified node used by the shared painters + forces. */
export interface GNode {
  id: string;
  kind: NodeKind;
  title: string;
  degree: number;
  // note-only
  noteType?: NoteType;
  folder?: string;
  tags?: string[];
  // entity-only
  entityType?: EntityType;
  isResult?: boolean;
  why?: string;
  // force-graph mutates these at runtime
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number | null;
  fy?: number | null;
  // client-side pin flag (mirrors fx/fy being set by a drag, not the sim)
  pinned?: boolean;
}

/** A unified edge/link. `kind` drives color, dash, distance and label. */
export interface GLink {
  source: string | GNode;
  target: string | GNode;
  kind: ExploreEdgeKind | "tag";
  label?: string;
  score?: number;
}

/** A custom color-group rule: notes matching `query` paint in `color`. */
export interface ColorGroup {
  id: string;
  query: string;
  color: string;
}

/** How nodes are colored on a canvas. */
export type ColorMode = "type" | "project" | "tag";

/** Everything the shared painters need that isn't per-node. */
export interface PaintContext {
  colorMode: ColorMode;
  groups: ColorGroup[];
  hoverId: string | null;
  /** ids matching the active search (null = no search running). */
  matchIds: Set<string> | null;
  /** the currently-focused search hit (for a brighter ring). */
  activeHitId: string | null;
  /** neighbor adjacency for hover dimming + edge highlight. */
  neighbors: Map<string, Set<string>>;
  /** ids the user expanded (subtle ring). */
  expandedIds: Set<string>;
  /** degree percentile per node id (0..1) for label LOD. */
  importance: Map<string, number>;
  /** highest-degree first N ids get labels even when zoomed out. */
  showTagsAsNodes: boolean;
}
