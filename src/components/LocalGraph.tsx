// LocalGraph ("Neighborhood") — the current note centered, with a depth slider
// (1–3) that re-fetches /api/explore/expand?depth=n. Reuses the shared graph
// canvas; clicking a node navigates to that note.

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import type { ExploreGraph } from "../../shared/types";
import { Spinner } from "./ui";
import {
  ForceGraphView,
  type ForceGraphHandle,
  GraphSearchBox,
  loadGroups,
  type GNode,
  type GLink,
  type ColorGroup,
} from "../graph";

export function LocalGraph({ rootId }: { rootId: string }) {
  const nav = useNavigate();
  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphHandle>(null);
  const [depth, setDepth] = useState(1);
  const [graph, setGraph] = useState<ExploreGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [size, setSize] = useState({ w: 280, h: 240 });
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState({ count: 0, index: 0 });
  const groups = useMemo<ColorGroup[]>(() => loadGroups(), []);

  useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .expand(rootId, depth)
      .then((r) => {
        if (alive) setGraph(r.graph);
      })
      .catch(() => {
        if (alive) setGraph({ nodes: [], edges: [] });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [rootId, depth]);

  const view = useMemo(() => {
    if (!graph) return { nodes: [] as GNode[], links: [] as GLink[] };
    const nodes: GNode[] = graph.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      degree: n.degree,
      noteType: n.noteType,
      folder: n.folder,
      tags: n.tags,
      entityType: n.entityType,
      isResult: n.id === rootId,
    }));
    const links: GLink[] = graph.edges.map((e) => ({
      source: String(e.source),
      target: String(e.target),
      kind: e.kind,
      label: e.label,
      score: e.score,
    }));
    return { nodes, links };
  }, [graph, rootId]);

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <GraphSearchBox
          value={search}
          onChange={setSearch}
          hitCount={hits.count}
          hitIndex={hits.index}
          onEnter={() => fgRef.current?.cycleHit()}
          onClear={() => setSearch("")}
          placeholder="Find nearby…"
        />
      </div>

      {/* Depth slider */}
      <div className="flex items-center gap-2 mb-2 px-1">
        <span className="text-[0.72rem] text-ink-faint shrink-0">Depth</span>
        <input
          type="range"
          min={1}
          max={3}
          step={1}
          value={depth}
          onChange={(e) => setDepth(Number(e.target.value))}
          className="flex-1 accent-accent h-1"
          aria-label="Neighborhood depth"
        />
        <span className="text-[0.72rem] font-semibold text-ink tabular-nums w-3 text-center">{depth}</span>
      </div>

      <div
        ref={wrapRef}
        className="relative h-[220px] rounded-xl border border-line bg-paper-100/50 overflow-hidden"
      >
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center text-ink-soft gap-2 text-xs">
            <Spinner size={14} /> Loading…
          </div>
        )}
        {!loading && view.nodes.length <= 1 && (
          <div className="absolute inset-0 flex items-center justify-center text-center px-4">
            <p className="text-ink-faint text-[0.78rem]">No linked notes nearby yet.</p>
          </div>
        )}
        {!loading && view.nodes.length > 1 && (
          <ForceGraphView
            ref={fgRef}
            nodes={view.nodes}
            links={view.links}
            width={size.w}
            height={size.h}
            colorMode="type"
            groups={groups}
            showTagsAsNodes={false}
            search={search}
            nodeRelSize={4}
            charge={-70}
            onHitsChange={(count, index) => setHits({ count, index })}
            onNodeClick={(n) => {
              if (n.kind === "note" && n.id !== rootId) nav(`/note/${encodeURIComponent(n.id)}`);
            }}
          />
        )}
      </div>
    </div>
  );
}
