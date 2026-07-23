import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type { GraphData } from "../../shared/types";
import { projectOf } from "../lib/projectColors";
import { ForceGraphView, type ForceGraphHandle, type GNode, type GLink, type ColorMode } from "../graph";

// Small, non-interactive preview of the graph for the Home card. Uses the same
// shared canvas layer as the full graphs so it always matches.
export function MiniGraph() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphHandle>(null);
  const [data, setData] = useState<GraphData | null>(null);
  const [size, setSize] = useState({ w: 300, h: 132 });

  useEffect(() => {
    api.graph().then(setData).catch(() => {});
  }, []);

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
    if (data) setTimeout(() => fgRef.current?.fit(), 300);
  }, [data, size]);

  const colorMode: ColorMode = useMemo(() => {
    if (!data) return "type";
    const p = new Set(data.nodes.map((n) => projectOf(n.folder)));
    p.delete("Inbox");
    p.delete("Clippings");
    return p.size >= 1 ? "project" : "type";
  }, [data]);

  const graph = useMemo(() => {
    if (!data) return { nodes: [] as GNode[], links: [] as GLink[] };
    const nodes: GNode[] = data.nodes.map((n) => ({
      id: n.id,
      kind: "note",
      title: n.title,
      noteType: n.type,
      folder: n.folder,
      tags: n.tags || [],
      degree: n.degree,
    }));
    const links: GLink[] = data.edges.map((e) => ({ source: e.source, target: e.target, kind: e.kind }));
    return { nodes, links };
  }, [data]);

  if (!data || data.nodes.length === 0) {
    return (
      <div ref={wrapRef} className="w-full h-full flex items-center justify-center text-ink-faint text-xs">
        {data ? "Links will appear here" : ""}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="w-full h-full pointer-events-none">
      <ForceGraphView
        ref={fgRef}
        nodes={graph.nodes}
        links={graph.links}
        width={size.w}
        height={size.h}
        colorMode={colorMode}
        groups={[]}
        showTagsAsNodes={false}
        search=""
        nodeRelSize={3}
        charge={-70}
        interactive={false}
        cooldownTicks={60}
      />
    </div>
  );
}
