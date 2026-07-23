// Canvas painters shared by every graph view. One place owns node shapes,
// labels (with zoom + importance LOD), search dimming, hover halos, pin badges,
// and per-kind edge styling — so a fix lands everywhere at once.

import { EDGE_STYLE, nodeColor, nodeRadius, type EdgeKindAll } from "./config";
import type { GNode, GLink, PaintContext } from "./types";

const DIM_ALPHA = 0.08;
const HOVER_DIM_ALPHA = 0.16;

/** Effective alpha for a node given search + hover state. */
function nodeAlpha(node: GNode, ctx: PaintContext): number {
  // Search dims non-matches hardest.
  if (ctx.matchIds && !ctx.matchIds.has(node.id)) return DIM_ALPHA;
  // Hover dims non-neighbors (but keep the hovered node + its neighbors bright).
  if (ctx.hoverId && ctx.hoverId !== node.id && !ctx.neighbors.get(ctx.hoverId)?.has(node.id)) {
    return HOVER_DIM_ALPHA;
  }
  return 1;
}

/** Effective alpha for a link given search + hover state. */
export function linkAlpha(link: GLink, ctx: PaintContext): number {
  const s = typeof link.source === "string" ? link.source : link.source.id;
  const t = typeof link.target === "string" ? link.target : link.target.id;
  if (ctx.matchIds && !(ctx.matchIds.has(s) && ctx.matchIds.has(t))) return DIM_ALPHA;
  if (ctx.hoverId) {
    const touches = s === ctx.hoverId || t === ctx.hoverId;
    return touches ? 1 : HOVER_DIM_ALPHA;
  }
  return 1;
}

/** Whether a node's label should render at the current zoom. */
function showLabel(node: GNode, globalScale: number, ctx: PaintContext): boolean {
  if (node.kind === "query") return true;
  if (node.id === ctx.hoverId) return true;
  if (ctx.activeHitId === node.id) return true;
  const imp = ctx.importance.get(node.id) ?? 0;
  // Zoomed in: everything. Mid zoom: important half. Zoomed out: only top hubs.
  if (globalScale > 1.4) return true;
  if (globalScale > 0.85) return imp > 0.4;
  return imp > 0.82;
}

/** Draw a single node (disc / entity diamond / query star / tag ring) + label. */
export function paintNode(
  node: GNode,
  ctx2d: CanvasRenderingContext2D,
  globalScale: number,
  ctx: PaintContext
): void {
  const alpha = nodeAlpha(node, ctx);
  ctx2d.globalAlpha = alpha;
  const color = nodeColor(node, ctx.colorMode, ctx.groups);
  const r = nodeRadius(node);
  const x = node.x || 0;
  const y = node.y || 0;

  if (node.kind === "query") {
    drawStar(ctx2d, x, y, 5, r + 3, (r + 3) / 2.3, color);
  } else if (node.kind === "entity") {
    ctx2d.beginPath();
    ctx2d.moveTo(x, y - r);
    ctx2d.lineTo(x + r, y);
    ctx2d.lineTo(x, y + r);
    ctx2d.lineTo(x - r, y);
    ctx2d.closePath();
    ctx2d.fillStyle = color;
    ctx2d.fill();
  } else if (node.kind === "tag") {
    // Hollow ring — display-only tag node.
    ctx2d.beginPath();
    ctx2d.arc(x, y, r, 0, 2 * Math.PI);
    ctx2d.strokeStyle = color;
    ctx2d.lineWidth = 1.1 / globalScale;
    ctx2d.stroke();
  } else {
    ctx2d.beginPath();
    ctx2d.arc(x, y, r, 0, 2 * Math.PI);
    ctx2d.fillStyle = color;
    ctx2d.fill();
  }

  // Expanded ring (subtle).
  if (ctx.expandedIds.has(node.id) && node.kind !== "tag") {
    ctx2d.beginPath();
    ctx2d.arc(x, y, r + 2.5, 0, 2 * Math.PI);
    ctx2d.strokeStyle = color;
    ctx2d.globalAlpha = alpha * 0.4;
    ctx2d.lineWidth = 1 / globalScale;
    ctx2d.stroke();
    ctx2d.globalAlpha = alpha;
  }

  // Hover halo + crisp outline. Active search hit gets an accent halo.
  const isActiveHit = ctx.activeHitId === node.id;
  if (node.id === ctx.hoverId || isActiveHit) {
    ctx2d.beginPath();
    ctx2d.arc(x, y, r + 3, 0, 2 * Math.PI);
    ctx2d.strokeStyle = isActiveHit ? "#c96f3f" : "rgba(44,40,34,0.9)";
    ctx2d.lineWidth = (isActiveHit ? 2.2 : 1.6) / globalScale;
    ctx2d.globalAlpha = alpha;
    ctx2d.stroke();
  }

  // Pin badge — a small dot at upper-right of a pinned node.
  if (node.pinned) {
    const bx = x + r * 0.75;
    const by = y - r * 0.75;
    ctx2d.beginPath();
    ctx2d.arc(bx, by, Math.max(1.4, r * 0.35), 0, 2 * Math.PI);
    ctx2d.fillStyle = "#2c2822";
    ctx2d.globalAlpha = alpha;
    ctx2d.fill();
  }

  // Label.
  if (showLabel(node, globalScale, ctx) && alpha > DIM_ALPHA) {
    const isQuery = node.kind === "query";
    let label = node.title.length > 24 ? node.title.slice(0, 23) + "…" : node.title;
    if (node.kind === "tag") label = "#" + label;
    const fontSize = isQuery
      ? Math.min(5.5, 13 / globalScale)
      : Math.min(4.4, 10 / globalScale);
    ctx2d.font = `${isQuery ? "600" : "500"} ${fontSize}px ${
      isQuery ? "Newsreader, serif" : "Inter, sans-serif"
    }`;
    ctx2d.textAlign = "center";
    ctx2d.textBaseline = "top";
    ctx2d.fillStyle = isQuery ? "#2c2822" : node.kind === "tag" ? "#8a8172" : "#5a5347";
    ctx2d.globalAlpha = alpha;
    ctx2d.fillText(label, x, y + r + 2);
  }

  ctx2d.globalAlpha = 1;
}

/** Draw an edge label at its midpoint (hover or high zoom). */
export function paintLinkLabel(
  link: any,
  ctx2d: CanvasRenderingContext2D,
  globalScale: number,
  ctx: PaintContext
): void {
  const src = link.source;
  const tgt = link.target;
  if (!src || !tgt || typeof src !== "object") return;
  const sId = src.id;
  const tId = tgt.id;
  const showByZoom = globalScale > 1.6;
  const showByHover = ctx.hoverId !== null && (sId === ctx.hoverId || tId === ctx.hoverId);
  if (!showByZoom && !showByHover) return;
  if (ctx.matchIds && !(ctx.matchIds.has(sId) && ctx.matchIds.has(tId))) return;
  const label = link.label || EDGE_STYLE[(link.kind as EdgeKindAll) || "explicit"]?.label;
  if (!label) return;
  const mx = (src.x + tgt.x) / 2;
  const my = (src.y + tgt.y) / 2;
  const fontSize = Math.min(3.6, 9 / globalScale);
  ctx2d.font = `500 ${fontSize}px Inter, sans-serif`;
  const pad = 1.5 / globalScale;
  const w = ctx2d.measureText(label).width;
  ctx2d.fillStyle = "rgba(250,246,239,0.82)";
  ctx2d.fillRect(mx - w / 2 - pad, my - fontSize / 2 - pad, w + pad * 2, fontSize + pad * 2);
  ctx2d.fillStyle = "#8a7f6c";
  ctx2d.textAlign = "center";
  ctx2d.textBaseline = "middle";
  ctx2d.fillText(label, mx, my);
}

export function linkColor(link: GLink): string {
  return EDGE_STYLE[(link.kind as EdgeKindAll) || "explicit"]?.color || "rgba(120,110,95,0.4)";
}
export function linkDash(link: GLink): number[] | null {
  return EDGE_STYLE[(link.kind as EdgeKindAll) || "explicit"]?.dash || null;
}
export function linkWidth(link: GLink): number {
  return link.kind === "explicit" ? 1.4 : 1;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outer: number,
  inner: number,
  color: string
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outer);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner);
    rot += step;
  }
  ctx.lineTo(cx, cy - outer);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}
