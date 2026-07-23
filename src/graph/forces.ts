// Shared d3-force tuning applied to a react-force-graph-2d instance.
//
// Fixes the old "empty & scattered" feel: per-kind link distances, a collision
// force sized to node radius + label clearance, and gentle x/y gravity so
// disconnected clusters drift home instead of flying apart. Reheats are capped
// and the sim pauses when the tab is hidden (caller wires that).

import { forceX, forceY, forceCollide } from "d3-force";
import { linkDistance, nodeRadius, type EdgeKindAll } from "./config";
import type { GNode } from "./types";

export interface ForceOptions {
  /** overall repulsion; smaller graphs want gentler values. */
  charge?: number;
  /** gravity pull toward center (0 disables). */
  gravity?: number;
  /** extra clearance added to each node's collision radius. */
  collidePad?: number;
}

/**
 * Configure all forces on a force-graph ref. Idempotent — safe to call whenever
 * the graph data or size changes.
 */
export function applyForces(fg: any, opts: ForceOptions = {}): void {
  if (!fg) return;
  const charge = opts.charge ?? -80;
  const gravity = opts.gravity ?? 0.045;
  const pad = opts.collidePad ?? 4;

  fg.d3Force("charge")?.strength(charge);

  const link = fg.d3Force("link");
  if (link) {
    link.distance((l: any) => linkDistance((l.kind as EdgeKindAll) || "explicit"));
  }

  // Collision keeps nodes (and their labels) from overlapping.
  fg.d3Force(
    "collide",
    forceCollide((n: GNode) => nodeRadius(n) + pad).iterations(2)
  );

  // Gentle centering gravity so lonely clusters don't drift off-screen.
  if (gravity > 0) {
    fg.d3Force("x", forceX(0).strength(gravity));
    fg.d3Force("y", forceY(0).strength(gravity));
  } else {
    fg.d3Force("x", null);
    fg.d3Force("y", null);
  }
}
