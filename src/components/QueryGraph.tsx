// QueryGraph — the live, query-centered, infinitely-expanding map.
//
// A virtual "query" node (accent star) sits at the center; notes are discs,
// entities are diamonds, tags are hollow rings. Clicking a note opens the
// preview drawer (host-handled); clicking an entity expands it. Expanding a
// node merges its neighbourhood from /api/explore/expand and records parentage,
// so Collapse removes exactly that node's subtree.
//
// Rendering, forces, search-dimming, pins, LOD, and the context menu all come
// from the shared src/graph/ layer — this file owns only the merge/expand logic
// and the Explore-specific toolbar.

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ExploreGraph, ExploreNode, ExploreEdge, ExploreEdgeKind } from "../../shared/types";
import { api } from "../lib/api";
import { Spinner } from "./ui";
import { GraphIcon } from "./Icons";
import {
  ForceGraphView,
  type ForceGraphHandle,
  GraphSearchBox,
  PillButton,
  ColorGroupsPopover,
  GraphContextMenu,
  type ContextMenuState,
  loadGroups,
  saveGroups,
  withTagNodes,
  EDGE_STYLE,
  EDGE_KINDS,
  type GNode,
  type GLink,
  type ColorMode,
  type ColorGroup,
} from "../graph";

export interface QueryGraphHandle {
  center: (id: string) => void;
  expand: (id: string) => void;
  collapse: (id: string) => void;
  toggleExpand: (id: string) => void;
  isExpanded: (id: string) => boolean;
}

interface Props {
  graph: ExploreGraph;
  onPreview: (id: string) => void;
  onNodeFocus?: (id: string | null) => void;
  onExpansionChange?: (expandedIds: string[]) => void;
}

export const QueryGraph = forwardRef<QueryGraphHandle, Props>(function QueryGraph(
  { graph, onPreview, onNodeFocus, onExpansionChange },
  ref
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphHandle>(null);
  const [size, setSize] = useState({ w: 600, h: 600 });
  const [expanding, setExpanding] = useState<string | null>(null);

  // Merged graph = base (query) + all expansions, tracked by parent for collapse.
  const [extraNodes, setExtraNodes] = useState<Map<string, ExploreNode>>(new Map());
  const [extraEdges, setExtraEdges] = useState<ExploreEdge[]>([]);
  const expansions = useRef<Map<string, Set<string>>>(new Map());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // Toolbar state.
  const [edgeFilter, setEdgeFilter] = useState<Set<ExploreEdgeKind | "tag">>(new Set(EDGE_KINDS));
  const [colorMode, setColorMode] = useState<ColorMode>("type");
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState({ count: 0, index: 0 });
  const [groups, setGroups] = useState<ColorGroup[]>(() => loadGroups());
  const [showTagNodes, setShowTagNodes] = useState(false);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => saveGroups(groups), [groups]);

  // Reset when a new query arrives.
  useEffect(() => {
    setExtraNodes(new Map());
    setExtraEdges([]);
    expansions.current = new Map();
    setExpandedIds(new Set());
    setEdgeFilter(new Set(EDGE_KINDS));
    setSearch("");
    setHiddenIds(new Set());
  }, [graph]);

  useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  // ---- Merge base + extras, then convert to shared GNode/GLink ----
  const merged = useMemo(() => {
    const nodeMap = new Map<string, ExploreNode>();
    for (const n of graph.nodes) nodeMap.set(n.id, n);
    for (const [id, n] of extraNodes) if (!nodeMap.has(id)) nodeMap.set(id, n);

    const edgeKey = (e: ExploreEdge) =>
      [String(e.source), String(e.target)].sort().join(`::${e.kind}::`);
    const edgeMap = new Map<string, ExploreEdge>();
    for (const e of graph.edges) edgeMap.set(edgeKey(e), e);
    for (const e of extraEdges) if (!edgeMap.has(edgeKey(e))) edgeMap.set(edgeKey(e), e);
    return { nodes: [...nodeMap.values()], edges: [...edgeMap.values()] };
  }, [graph, extraNodes, extraEdges]);

  // Apply edge-kind filter, drop edges to hidden endpoints, convert shapes.
  const view = useMemo(() => {
    const keptEdges = merged.edges.filter((e) => edgeFilter.has(e.kind));
    const nodes: GNode[] = merged.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      degree: n.degree,
      noteType: n.noteType,
      folder: n.folder,
      tags: n.tags,
      entityType: n.entityType,
      isResult: n.isResult,
      why: n.why,
    }));
    const links: GLink[] = keptEdges.map((e) => ({
      source: String(e.source),
      target: String(e.target),
      kind: e.kind,
      label: e.label,
      score: e.score,
    }));
    return withTagNodes(nodes, links, showTagNodes);
  }, [merged, edgeFilter, showTagNodes]);

  // ---- Expand / collapse ----
  const notifyExpansion = (set: Set<string>) => onExpansionChange?.([...set]);

  const doExpand = async (id: string) => {
    if (expandedIds.has(id)) return;
    setExpanding(id);
    try {
      const { graph: sub } = await api.expand(id);
      const knownIds = new Set(merged.nodes.map((n) => n.id));
      const introduced = new Set<string>();
      const addNodes = new Map(extraNodes);
      for (const n of sub.nodes) {
        if (!knownIds.has(n.id) && !addNodes.has(n.id)) {
          addNodes.set(n.id, n);
          introduced.add(n.id);
        }
      }
      setExtraNodes(addNodes);
      setExtraEdges((prev) => [...prev, ...sub.edges]);
      expansions.current.set(id, introduced);
      setExpandedIds((prev) => {
        const next = new Set(prev).add(id);
        notifyExpansion(next);
        return next;
      });
    } catch {
      /* best-effort */
    } finally {
      setExpanding(null);
      setTimeout(() => fgRef.current?.fit(), 300);
    }
  };

  const collapse = (id: string) => {
    const introduced = expansions.current.get(id);
    expansions.current.delete(id);
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      if (introduced && introduced.size) {
        for (const nid of introduced) {
          next.delete(nid);
          expansions.current.delete(nid);
        }
      }
      notifyExpansion(next);
      return next;
    });
    if (introduced && introduced.size) {
      setExtraNodes((prev) => {
        const nm = new Map(prev);
        for (const nid of introduced) nm.delete(nid);
        return nm;
      });
      setExtraEdges((prev) =>
        prev.filter((e) => !introduced.has(String(e.source)) && !introduced.has(String(e.target)))
      );
    }
    setTimeout(() => fgRef.current?.fit(), 200);
  };

  const isExpanded = (id: string) => expandedIds.has(id);

  useImperativeHandle(ref, () => ({
    center: (id: string) => fgRef.current?.center(id),
    expand: (id: string) => doExpand(id),
    collapse: (id: string) => collapse(id),
    toggleExpand: (id: string) => (expandedIds.has(id) ? collapse(id) : doExpand(id)),
    isExpanded,
  }));

  const togglePin = (id: string) => {
    const nowPinned = fgRef.current?.togglePin?.(id);
    setPinnedIds((prev) => {
      const next = new Set(prev);
      nowPinned ? next.add(id) : next.delete(id);
      return next;
    });
  };
  const hide = (id: string) => setHiddenIds((prev) => new Set(prev).add(id));

  const presentKinds = EDGE_KINDS.filter((k) => merged.edges.some((e) => e.kind === k) || (k === "tag" && showTagNodes));

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-line bg-paper-100/50">
        <button
          onClick={() => fgRef.current?.fit()}
          className="inline-flex items-center gap-1.5 text-[0.76rem] font-medium text-ink-soft bg-card border border-line rounded-lg px-2.5 py-1 hover:text-ink hover:border-accent-soft transition-colors"
          title="Fit the whole map in view"
        >
          <GraphIcon size={13} /> Fit
        </button>

        <GraphSearchBox
          value={search}
          onChange={setSearch}
          hitCount={hits.count}
          hitIndex={hits.index}
          onEnter={() => fgRef.current?.cycleHit()}
          onClear={() => setSearch("")}
        />

        <span className="w-px h-4 bg-line mx-0.5" />

        <div className="inline-flex bg-paper-200 rounded-lg p-0.5 border border-line">
          <ColorByBtn active={colorMode === "type"} onClick={() => setColorMode("type")} label="Type" />
          <ColorByBtn active={colorMode === "project"} onClick={() => setColorMode("project")} label="Project" />
          <ColorByBtn active={colorMode === "tag"} onClick={() => setColorMode("tag")} label="Tag" />
        </div>
        <ColorGroupsPopover groups={groups} onChange={setGroups} />

        <span className="w-px h-4 bg-line mx-0.5" />

        <PillButton active={showTagNodes} onClick={() => setShowTagNodes((v) => !v)} title="Show tags as hollow nodes">
          Tags as nodes
        </PillButton>

        {/* Edge-kind toggles (only kinds present) */}
        {presentKinds.map((k) => (
          <PillButton
            key={k}
            active={edgeFilter.has(k)}
            onClick={() =>
              setEdgeFilter((prev) => {
                const next = new Set(prev);
                next.has(k) ? next.delete(k) : next.add(k);
                return next;
              })
            }
          >
            <svg width="14" height="6" className="shrink-0">
              <line
                x1="0"
                y1="3"
                x2="14"
                y2="3"
                stroke={EDGE_STYLE[k].color}
                strokeWidth="1.5"
                strokeDasharray={EDGE_STYLE[k].dash ? EDGE_STYLE[k].dash!.join(" ") : undefined}
              />
            </svg>
            {EDGE_STYLE[k].label}
          </PillButton>
        ))}

        {hiddenIds.size > 0 && (
          <button
            onClick={() => setHiddenIds(new Set())}
            className="text-[0.74rem] font-medium text-accent hover:text-accent-hover ml-1"
          >
            Unhide {hiddenIds.size}
          </button>
        )}
      </div>

      {/* Canvas */}
      <div ref={wrapRef} className="flex-1 relative overflow-hidden">
        {expanding && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 text-[0.8rem] text-ink-soft bg-card/90 border border-line rounded-full px-3 py-1.5 shadow-card">
            <Spinner size={14} /> Expanding…
          </div>
        )}
        {view.nodes.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center text-center px-6">
            <p className="text-ink-faint text-sm">Nothing to map for this search yet.</p>
          </div>
        ) : (
          <ForceGraphView
            ref={fgRef}
            nodes={view.nodes}
            links={view.links}
            width={size.w}
            height={size.h}
            colorMode={colorMode}
            groups={groups}
            showTagsAsNodes={showTagNodes}
            search={search}
            expandedIds={expandedIds}
            hiddenIds={hiddenIds}
            nodeRelSize={5}
            charge={-90}
            onHitsChange={(count, index) => setHits({ count, index })}
            onNodePinned={(id) => setPinnedIds((prev) => new Set(prev).add(id))}
            onNodeHover={(n) => onNodeFocus?.(n && n.kind === "note" ? n.id : null)}
            onNodeClick={(n) => {
              if (n.kind === "note") onPreview(n.id);
              else if (n.kind === "entity") doExpand(n.id);
              else if (n.kind === "query") fgRef.current?.fit();
            }}
            onNodeDoubleClick={(n) => {
              if (pinnedIds.has(n.id)) togglePin(n.id);
              else if (n.kind === "note") onPreview(n.id);
            }}
            onContextMenu={(n, screen) =>
              setMenu({
                x: screen.x,
                y: screen.y,
                nodeId: n.id,
                nodeKind: n.kind,
                isExpanded: expandedIds.has(n.id),
                isPinned: pinnedIds.has(n.id),
              })
            }
          />
        )}
      </div>

      <GraphContextMenu
        menu={menu}
        onClose={() => setMenu(null)}
        onOpen={(id) => onPreview(id)}
        onExpand={(id) => (isExpanded(id) ? collapse(id) : doExpand(id))}
        onPin={togglePin}
        onHide={hide}
      />
    </div>
  );
});

function ColorByBtn({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`px-2 py-0.5 rounded-md text-[0.72rem] font-medium transition-all ${
        active ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}
