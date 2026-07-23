// ForceGraphView — the one force-graph canvas every view renders through.
//
// Owns: shared d3 forces, canvas painters, search-that-filters (dim + hit
// cycling), hover halos, drag-to-pin (fx/fy), right-click context menu,
// client-side hide set, animated expand/zoom/fit, and pausing the sim when the
// tab is hidden. Hosts pass data + config and wire a few callbacks; they never
// reach into force-graph internals directly.

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import ForceGraph2D from "react-force-graph-2d";
import { applyForces } from "./forces";
import {
  paintNode,
  paintLinkLabel,
  linkColor as linkColorFn,
  linkDash,
  linkWidth,
  linkAlpha,
} from "./painters";
import { buildNeighbors, buildImportance } from "./config";
import { matchNodeIds, orderedHits } from "./search";
import type { GNode, GLink, ColorGroup, ColorMode, PaintContext } from "./types";

export interface ForceGraphHandle {
  fit: () => void;
  center: (id: string) => void;
  cycleHit: () => void;
  getHits: () => string[];
  /** Toggle a pin on the live node (sets/clears fx/fy). Returns new pinned state. */
  togglePin: (id: string) => boolean;
}

interface Props {
  nodes: GNode[];
  links: GLink[];
  width: number;
  height: number;
  colorMode: ColorMode;
  groups: ColorGroup[];
  showTagsAsNodes: boolean;
  /** live search text (dims non-matches). */
  search: string;
  /** ids the host considers "expanded" (subtle ring). */
  expandedIds?: Set<string>;
  /** client-side hidden ids (excluded from render). */
  hiddenIds?: Set<string>;
  /** nodeRelSize passed to force-graph. */
  nodeRelSize?: number;
  charge?: number;
  gravity?: number;
  onNodeClick?: (n: GNode) => void;
  onNodeDoubleClick?: (n: GNode) => void;
  onNodeHover?: (n: GNode | null) => void;
  onContextMenu?: (n: GNode, screen: { x: number; y: number }) => void;
  /** fired when a drag pins a node, so the host can persist pinned state. */
  onNodePinned?: (id: string) => void;
  /** called after a hit-count recompute so the host can show "3 of 24". */
  onHitsChange?: (count: number, index: number) => void;
  /** interaction toggles (MiniGraph turns these off). */
  interactive?: boolean;
  cooldownTicks?: number;
}

export const ForceGraphView = forwardRef<ForceGraphHandle, Props>(function ForceGraphView(
  {
    nodes,
    links,
    width,
    height,
    colorMode,
    groups,
    showTagsAsNodes,
    search,
    expandedIds,
    hiddenIds,
    nodeRelSize = 5,
    charge = -80,
    gravity = 0.045,
    onNodeClick,
    onNodeDoubleClick,
    onNodeHover,
    onContextMenu,
    onNodePinned,
    onHitsChange,
    interactive = true,
    cooldownTicks = 120,
  },
  ref
) {
  const fgRef = useRef<any>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hitIndex, setHitIndex] = useState(0);

  // Persistent node + link objects keyed by identity, so force-graph keeps
  // positions (and its resolved link.source/target object references) across
  // re-renders even though hosts pass fresh arrays each time. Re-cloning links
  // every render feeds force-graph string endpoints for already-resolved nodes,
  // which desyncs its internal state — hence the reuse.
  const nodeCache = useRef<Map<string, GNode>>(new Map());
  const linkCache = useRef<Map<string, GLink>>(new Map());

  // Filter out hidden nodes (and their touching links). Never mutates the host's
  // input; reuses retained node objects (copying over fresh non-positional props).
  const visible = useMemo(() => {
    const hidden = hiddenIds || new Set<string>();
    const cache = nodeCache.current;
    const seen = new Set<string>();
    const keptNodes: GNode[] = [];
    for (const incoming of nodes) {
      if (hidden.has(incoming.id)) continue;
      seen.add(incoming.id);
      const retained = cache.get(incoming.id);
      if (retained) {
        // Refresh mutable props but keep x/y/vx/vy/fx/fy on the retained object.
        retained.title = incoming.title;
        retained.degree = incoming.degree;
        retained.noteType = incoming.noteType;
        retained.folder = incoming.folder;
        retained.tags = incoming.tags;
        retained.entityType = incoming.entityType;
        retained.isResult = incoming.isResult;
        retained.why = incoming.why;
        keptNodes.push(retained);
      } else {
        const copy = { ...incoming };
        cache.set(incoming.id, copy);
        keptNodes.push(copy);
      }
    }
    // Drop cache entries no longer present.
    for (const id of [...cache.keys()]) if (!seen.has(id)) cache.delete(id);

    const keptIds = new Set(keptNodes.map((n) => n.id));
    const idOf = (e: string | GNode) => (typeof e === "string" ? e : e.id);
    const lcache = linkCache.current;
    const seenLinks = new Set<string>();
    const keptLinks: GLink[] = [];
    for (const l of links) {
      const s = idOf(l.source);
      const t = idOf(l.target);
      if (!keptIds.has(s) || !keptIds.has(t)) continue;
      const key = `${s}::${t}::${l.kind}`;
      seenLinks.add(key);
      const retained = lcache.get(key);
      if (retained) {
        retained.label = l.label;
        retained.score = l.score;
        keptLinks.push(retained);
      } else {
        const copy: GLink = { source: s, target: t, kind: l.kind, label: l.label, score: l.score };
        lcache.set(key, copy);
        keptLinks.push(copy);
      }
    }
    for (const key of [...lcache.keys()]) if (!seenLinks.has(key)) lcache.delete(key);
    return { nodes: keptNodes, links: keptLinks };
  }, [nodes, links, hiddenIds]);

  const neighbors = useMemo(() => buildNeighbors(visible.links), [visible.links]);
  const importance = useMemo(() => buildImportance(visible.nodes), [visible.nodes]);

  const matchIds = useMemo(
    () => (search.trim() ? matchNodeIds(visible.nodes, search) : null),
    [visible.nodes, search]
  );
  const hits = useMemo(() => (matchIds ? orderedHits(visible.nodes, matchIds) : []), [visible.nodes, matchIds]);

  // Report hit count whenever the match set changes; reset the cycle index.
  useEffect(() => {
    setHitIndex(0);
    onHitsChange?.(hits.length, 0);
    // Center the first hit when a search yields results.
    if (hits.length && fgRef.current) centerOn(hits[0], false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hits.length, search]);

  const paintCtx: PaintContext = {
    colorMode,
    groups,
    hoverId,
    matchIds,
    activeHitId: hits.length ? hits[hitIndex % hits.length] : null,
    neighbors,
    expandedIds: expandedIds || new Set(),
    importance,
    showTagsAsNodes,
  };
  // Keep a ref so force-graph's paint callbacks always see the latest ctx.
  const ctxRef = useRef(paintCtx);
  ctxRef.current = paintCtx;

  const fit = () => {
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(500, 60);
    setTimeout(() => {
      if (fgRef.current && fgRef.current.zoom() > 3) fgRef.current.zoom(3, 300);
    }, 520);
  };

  const centerOn = (id: string, zoom = true) => {
    const fg = fgRef.current;
    if (!fg || typeof fg.centerAt !== "function") return;
    const node = nodeCache.current.get(id) as any;
    if (!node || node.x == null) return;
    fg.centerAt(node.x, node.y, 600);
    if (zoom) fg.zoom(2.4, 600);
    setHoverId(id);
  };

  const cycleHit = () => {
    if (!hits.length) return;
    const next = (hitIndex + 1) % hits.length;
    setHitIndex(next);
    onHitsChange?.(hits.length, next);
    centerOn(hits[next]);
  };

  const togglePin = (id: string): boolean => {
    const fg = fgRef.current;
    const node: any = nodeCache.current.get(id);
    if (!fg || !node) return false;
    if (node.pinned) {
      node.pinned = false;
      node.fx = undefined;
      node.fy = undefined;
    } else {
      node.pinned = true;
      node.fx = node.x;
      node.fy = node.y;
    }
    fg.d3ReheatSimulation?.();
    return Boolean(node.pinned);
  };

  useImperativeHandle(ref, () => ({
    fit,
    center: (id: string) => centerOn(id),
    cycleHit,
    getHits: () => hits,
    togglePin,
  }));

  // A single click handler that also synthesizes double-clicks (force-graph has
  // no native onNodeDoubleClick). Rebuilt when the host callbacks change.
  const clickHandler = useMemo(
    () => makeClickHandler(onNodeClick, onNodeDoubleClick),
    [onNodeClick, onNodeDoubleClick]
  );

  // (Re)configure forces on data / size / knob changes.
  useEffect(() => {
    if (fgRef.current) {
      applyForces(fgRef.current, { charge, gravity });
      setTimeout(fit, 400);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible.nodes.length, width, charge, gravity]);

  // Pause the simulation when the tab is hidden; resume (gentle reheat) on show.
  useEffect(() => {
    const onVis = () => {
      const fg = fgRef.current;
      if (!fg) return;
      if (document.hidden) fg.pauseAnimation?.();
      else {
        fg.resumeAnimation?.();
        fg.d3ReheatSimulation?.();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  return (
    <ForceGraph2D
      ref={fgRef}
      width={width}
      height={height}
      graphData={visible as any}
      backgroundColor="rgba(0,0,0,0)"
      nodeRelSize={nodeRelSize}
      cooldownTicks={cooldownTicks}
      onEngineStop={fit}
      enableNodeDrag={interactive}
      enableZoomInteraction={interactive}
      enablePanInteraction={interactive}
      onNodeHover={(n: any) => {
        setHoverId(n ? n.id : null);
        onNodeHover?.(n || null);
      }}
      onNodeClick={interactive ? (n: any) => clickHandler(n) : undefined}
      onNodeRightClick={
        interactive
          ? (n: any, e: MouseEvent) => {
              e.preventDefault();
              onContextMenu?.(n, { x: e.clientX, y: e.clientY });
            }
          : undefined
      }
      onNodeDrag={(n: any) => {
        // Live-pin while dragging so the node doesn't snap back.
        n.fx = n.x;
        n.fy = n.y;
      }}
      onNodeDragEnd={(n: any) => {
        // Pin on drop (Obsidian-style). Double-click clears (host wires that).
        n.fx = n.x;
        n.fy = n.y;
        n.pinned = true;
        onNodePinned?.(n.id);
      }}
      linkColor={(l: any) => linkColorFn(l)}
      linkLineDash={(l: any) => linkDash(l)}
      linkWidth={(l: any) => linkWidth(l)}
      linkDirectionalParticles={0}
      linkCanvasObjectMode={() => "after"}
      linkCanvasObject={(link: any, ctx: CanvasRenderingContext2D, scale: number) => {
        // Apply per-link alpha before drawing the label (edges themselves use
        // the built-in painter; we tint via a translucent overdraw + label).
        const a = linkAlpha(link, ctxRef.current);
        if (a < 1) {
          // Redraw the segment dimmed on top of the built-in one.
          ctx.globalAlpha = 1 - a;
          ctx.strokeStyle = "rgba(250,246,239,1)";
          ctx.lineWidth = (linkWidth(link) + 0.6) / scale;
          ctx.beginPath();
          ctx.moveTo(link.source.x, link.source.y);
          ctx.lineTo(link.target.x, link.target.y);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        paintLinkLabel(link, ctx, scale, ctxRef.current);
      }}
      nodeCanvasObject={(node: any, ctx: CanvasRenderingContext2D, scale: number) => {
        paintNode(node, ctx, scale, ctxRef.current);
      }}
      nodePointerAreaPaint={(node: any, color: string, ctx: CanvasRenderingContext2D) => {
        const r = 6;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r, 0, 2 * Math.PI);
        ctx.fill();
      }}
      onBackgroundClick={interactive ? () => setHoverId(null) : undefined}
    />
  );
});

// force-graph has no onNodeDoubleClick; synthesize one from rapid clicks so a
// single click still fires. If no double handler is wired, clicks pass straight
// through with no delay.
function makeClickHandler(
  onClick?: (n: GNode) => void,
  onDouble?: (n: GNode) => void
) {
  if (!onDouble) return (n: GNode) => onClick?.(n);
  let last = 0;
  let lastId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (n: GNode) => {
    const now = Date.now();
    if (lastId === n.id && now - last < 300) {
      if (timer) clearTimeout(timer);
      lastId = null;
      last = 0;
      onDouble(n);
      return;
    }
    last = now;
    lastId = n.id;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onClick?.(n);
      timer = null;
    }, 220);
  };
}
