import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import type { GraphData } from "../../shared/types";
import { GraphIcon } from "../components/Icons";
import { Card, Spinner } from "../components/ui";
import { projectColor, projectOf } from "../lib/projectColors";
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
  TYPE_COLOR,
  type GNode,
  type GLink,
  type ColorMode,
  type ColorGroup,
} from "../graph";

export default function GraphPage() {
  const nav = useNavigate();
  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphHandle>(null);
  const [data, setData] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(true);
  const [size, setSize] = useState({ w: 800, h: 600 });

  const [showSemantic, setShowSemantic] = useState(true);
  const [colorMode, setColorMode] = useState<ColorMode>("type");
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState({ count: 0, index: 0 });

  const [groups, setGroups] = useState<ColorGroup[]>(() => loadGroups());
  const [showOrphans, setShowOrphans] = useState(true);
  const [showTagNodes, setShowTagNodes] = useState(false);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => saveGroups(groups), [groups]);

  const load = () => {
    setLoading(true);
    api
      .graph()
      .then((g) => {
        setData(g);
        const projects = new Set(g.nodes.map((n) => projectOf(n.folder)));
        projects.delete("Inbox");
        projects.delete("Clippings");
        if (projects.size >= 1) setColorMode("project");
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  useEffect(() => {
    if (!wrapRef.current) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({ w: r.width, h: r.height });
    });
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const projectsInGraph = useMemo(() => {
    if (!data) return [] as string[];
    const set = new Set(data.nodes.map((n) => projectOf(n.folder)));
    return [...set].sort((a, b) => {
      const rank = (x: string) => (x === "Inbox" ? -1 : x === "Clippings" ? 1 : 0);
      return rank(a) - rank(b) || a.localeCompare(b);
    });
  }, [data]);

  // Build the shared GNode/GLink shape from GraphData, applying orphan + AI-link
  // toggles, then injecting tag-nodes if enabled.
  const graph = useMemo(() => {
    if (!data) return { nodes: [] as GNode[], links: [] as GLink[] };
    const edges = showSemantic ? data.edges : data.edges.filter((e) => e.kind === "explicit");
    const connected = new Set<string>();
    for (const e of edges) {
      connected.add(e.source);
      connected.add(e.target);
    }
    const nodes: GNode[] = data.nodes
      .filter((n) => showOrphans || connected.has(n.id))
      .map<GNode>((n) => ({
        id: n.id,
        kind: "note",
        title: n.title,
        noteType: n.type,
        folder: n.folder,
        tags: n.tags || [],
        degree: n.degree,
      }));
    const nodeIds = new Set(nodes.map((n) => n.id));
    const links: GLink[] = edges
      .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
      .map((e) => ({ source: e.source, target: e.target, kind: e.kind }));
    return withTagNodes(nodes, links, showTagNodes);
  }, [data, showSemantic, showOrphans, showTagNodes]);

  const hasSemantic = data?.edges.some((e) => e.kind === "semantic");

  const togglePin = (id: string) => {
    const nowPinned = fgRef.current?.togglePin(id);
    setPinnedIds((prev) => {
      const next = new Set(prev);
      nowPinned ? next.add(id) : next.delete(id);
      return next;
    });
  };
  const hide = (id: string) => setHiddenIds((prev) => new Set(prev).add(id));

  return (
    <div className="h-full flex flex-col">
      {/* Header bar */}
      <div className="px-8 pt-8 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">Your web of ideas</h1>
          <p className="text-ink-soft text-[0.98rem] mt-0.5">
            Every note is a dot. Every link is a line. Bigger dots have more connections.
          </p>
        </div>
        <GraphSearchBox
          value={search}
          onChange={setSearch}
          hitCount={hits.count}
          hitIndex={hits.index}
          onEnter={() => fgRef.current?.cycleHit()}
          onClear={() => setSearch("")}
          placeholder="Find a note…"
        />
      </div>

      {/* Toolbar: color-by + toggles + groups + legend */}
      <div className="px-8 pb-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.82rem] text-ink-soft">
        <div className="inline-flex bg-paper-200 rounded-lg p-0.5 border border-line">
          <ColorByBtn active={colorMode === "project"} onClick={() => setColorMode("project")} label="Project" />
          <ColorByBtn active={colorMode === "type"} onClick={() => setColorMode("type")} label="Type" />
          <ColorByBtn active={colorMode === "tag"} onClick={() => setColorMode("tag")} label="Tag" />
        </div>

        <ColorGroupsPopover groups={groups} onChange={setGroups} />

        <span className="w-px h-4 bg-line" />

        <PillButton active={showOrphans} onClick={() => setShowOrphans((v) => !v)} title="Show notes with no links">
          Orphans
        </PillButton>
        <PillButton active={showTagNodes} onClick={() => setShowTagNodes((v) => !v)} title="Show tags as hollow nodes linking notes that share them">
          Tags as nodes
        </PillButton>
        {hasSemantic && (
          <PillButton active={showSemantic} onClick={() => setShowSemantic((v) => !v)} title="Show AI-suggested links">
            AI links
          </PillButton>
        )}
        <button
          onClick={() => fgRef.current?.fit()}
          className="inline-flex items-center gap-1.5 text-[0.74rem] font-medium text-ink-soft bg-card border border-line rounded-lg px-2 py-1 hover:text-ink hover:border-accent-soft transition-colors"
          title="Fit the whole map in view"
        >
          <GraphIcon size={12} /> Fit
        </button>

        {hiddenIds.size > 0 && (
          <button
            onClick={() => setHiddenIds(new Set())}
            className="text-[0.74rem] font-medium text-accent hover:text-accent-hover"
          >
            Unhide {hiddenIds.size}
          </button>
        )}
      </div>

      {/* Legend */}
      <div className="px-8 pb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.8rem] text-ink-soft">
        {colorMode === "type" ? (
          <>
            <LegendDot color={TYPE_COLOR.note} label="Notes" />
            <LegendDot color={TYPE_COLOR.web} label="Web clips" />
            <LegendDot color={TYPE_COLOR.youtube} label="YouTube" />
          </>
        ) : colorMode === "project" ? (
          projectsInGraph.map((p) => <LegendDot key={p} color={projectColor(p)} label={p} />)
        ) : (
          <span className="text-ink-faint">Colored by first tag</span>
        )}
      </div>

      {/* Graph canvas */}
      <div ref={wrapRef} className="flex-1 relative mx-6 mb-6 rounded-2xl border border-line bg-card/50 shadow-card overflow-hidden">
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center text-ink-soft gap-2">
            <Spinner /> Drawing your graph…
          </div>
        )}
        {!loading && data && data.nodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6">
            <div className="w-14 h-14 rounded-2xl bg-accent-faint flex items-center justify-center mb-4">
              <GraphIcon className="text-accent" size={26} />
            </div>
            <h3 className="font-semibold text-ink text-lg mb-1">Nothing to map yet</h3>
            <p className="text-ink-soft text-sm max-w-xs">
              Once you have a few notes linked together, they'll appear here as a living map.
            </p>
          </div>
        )}
        {!loading && data && data.nodes.length > 0 && (
          <ForceGraphView
            ref={fgRef}
            nodes={graph.nodes}
            links={graph.links}
            width={size.w}
            height={size.h}
            colorMode={colorMode}
            groups={groups}
            showTagsAsNodes={showTagNodes}
            search={search}
            hiddenIds={hiddenIds}
            nodeRelSize={4}
            charge={-70}
            onHitsChange={(count, index) => setHits({ count, index })}
            onNodePinned={(id) => setPinnedIds((prev) => new Set(prev).add(id))}
            onNodeClick={(n) => n.kind === "note" && nav(`/note/${encodeURIComponent(n.id)}`)}
            onNodeDoubleClick={(n) => {
              // Double-click a pinned node unpins it; otherwise opens the note.
              if (pinnedIds.has(n.id) || n.pinned) {
                const nowPinned = fgRef.current?.togglePin(n.id);
                setPinnedIds((prev) => {
                  const next = new Set(prev);
                  nowPinned ? next.add(n.id) : next.delete(n.id);
                  return next;
                });
              } else if (n.kind === "note") {
                nav(`/note/${encodeURIComponent(n.id)}`);
              }
            }}
            onContextMenu={(n, screen) =>
              setMenu({
                x: screen.x,
                y: screen.y,
                nodeId: n.id,
                nodeKind: n.kind,
                isExpanded: false,
                isPinned: pinnedIds.has(n.id),
              })
            }
          />
        )}

        {!loading && data && !data.aiEnabled && data.nodes.length > 0 && (
          <Card className="absolute bottom-4 left-4 max-w-xs px-4 py-3">
            <p className="text-[0.82rem] text-ink-soft leading-snug">
              <span className="font-semibold text-ink">Tip:</span> add a free AI key in Settings to reveal
              dashed “these ideas are related” links the AI discovers on its own.
            </p>
          </Card>
        )}
      </div>

      <GraphContextMenu
        menu={menu}
        onClose={() => setMenu(null)}
        onOpen={(id) => nav(`/note/${encodeURIComponent(id)}`)}
        onPin={togglePin}
        onHide={hide}
      />
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}

function ColorByBtn({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`px-2.5 py-1 rounded-md text-[0.78rem] font-medium transition-all ${
        active ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}
