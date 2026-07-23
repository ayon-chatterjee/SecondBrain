// Explore engine — assembles the unified /api/explore response.
//
// One query → ranked notes + blocks + entities + related-concepts +
// backlinks-of-top + a query-centered graph, each item carrying a human "why".
// Everything non-AI (lexical, links, link-graph, cached entities/embeddings)
// works keyless / quota-paused; the response reports which signals were live.

import { cosine } from "./embeddings.ts";
import type { EmbeddingEngine } from "./embeddings.ts";
import type { EntityEngine } from "./entities.ts";
import type { VaultStore } from "./vault.ts";
import {
  DEFAULT_WEIGHTS,
  blendScore,
  buildWhy,
  normalizeMap,
  pageRank,
  recencyScore,
  type RankWeights,
} from "./rank.ts";
import { normalizeEntityName } from "./entities.ts";
import type {
  Settings,
  ExploreResponse,
  ExploreResult,
  BlockResult,
  EntityHit,
  RelatedConcept,
  ExploreGraph,
  ExploreNode,
  ExploreEdge,
  ScoreComponents,
  MatchKind,
  NoteType,
  GraphEdge,
} from "../shared/types.ts";

const EDGE_LABEL: Record<string, string> = {
  explicit: "links to",
  semantic: "related (AI)",
  mentions: "mentions",
  cooccurs: "appears with",
  project: "same project",
  tag: "tagged",
};

const emptyComponents = (): ScoreComponents => ({
  semantic: 0,
  lexical: 0,
  backlinks: 0,
  pagerank: 0,
  recency: 0,
  frequency: 0,
});

export interface ExploreDeps {
  store: VaultStore;
  embeddings: EmbeddingEngine;
  entities: EntityEngine;
}

/** Shared cache of the whole-graph PageRank, keyed by vault revision + edge count. */
class PageRankCache {
  private key = "";
  private ranks = new Map<string, number>();
  get(store: VaultStore, edges: GraphEdge[]): Map<string, number> {
    const k = `${store.revision}:${edges.length}`;
    if (k !== this.key) {
      this.ranks = pageRank(store.allNoteIds(), edges);
      this.key = k;
    }
    return this.ranks;
  }
}
const prCache = new PageRankCache();

/**
 * Build the full explore response. `expandFrom` limits/roots the graph when
 * called from /expand (a single node's neighborhood); when unset it's a
 * fresh query-centered graph.
 */
export async function explore(
  query: string,
  cfg: Settings,
  deps: ExploreDeps,
  opts: { weights?: RankWeights; maxNodes?: number } = {}
): Promise<ExploreResponse> {
  const { store, embeddings, entities } = deps;
  const weights = opts.weights || DEFAULT_WEIGHTS;
  const maxNodes = opts.maxNodes ?? 60;
  const q = query.trim();

  const aiKey = (cfg.provider === "openai" ? cfg.openai.apiKey : cfg.gemini.apiKey).trim();
  const wantAi = Boolean(aiKey);

  const signals = {
    lexical: true,
    links: true,
    semantic: false,
    entities: entities.hasEntities,
  };

  const empty: ExploreResponse = {
    query: q,
    results: [],
    blocks: [],
    entities: [],
    relatedConcepts: [],
    backlinksOfTop: [],
    graph: { nodes: [], edges: [] },
    aiEnabled: wantAi,
    signals,
  };
  if (!q) return empty;

  // ---- 1. Lexical (always) ----
  const lexical = store.lexicalSearch(q, 30);
  const lexMap = new Map<string, number>();
  for (const l of lexical) lexMap.set(l.id, l.score);
  const lexNorm = normalizeMap(lexMap);

  // ---- 2. Semantic (AI + embeddings) ----
  let queryVec: number[] | null = null;
  const semMap = new Map<string, number>(); // id → cosine
  let notice: string | undefined;
  if (wantAi && embeddings.hasEmbeddings) {
    try {
      queryVec = await embeddings.embedQuery(cfg, q);
      const sem = embeddings.semanticSearch(queryVec, 30, 0.3);
      for (const s of sem) semMap.set(s.id, s.score);
      signals.semantic = true;
    } catch (e) {
      // Quota-paused or transient: degrade to lexical/links, stay honest.
      notice = "Meaning-based ranking is paused right now (AI quota). Showing word, link, and entity matches.";
    }
  } else if (wantAi && !embeddings.hasEmbeddings) {
    notice = "Add depth by indexing your notes for AI in Settings — then search finds ideas by meaning too.";
  }

  // ---- 3. Entity matching ----
  // Entities whose name overlaps the query text (name-match + fuzzy contains).
  const qLower = q.toLowerCase();
  const qNormWords = new Set(qLower.split(/\W+/).filter((w) => w.length > 2));
  const allEntities = entities.hasEntities ? entities.allEntities() : [];
  const matchedEntities = allEntities.filter((e) => {
    const en = e.name.toLowerCase();
    if (en.includes(qLower) || qLower.includes(en)) return true;
    // token overlap
    const toks = en.split(/\W+/).filter((w) => w.length > 2);
    return toks.some((t) => qNormWords.has(t));
  });
  // Per-note: which matched entities does it mention? (for frequency + why)
  const entitiesByNote = new Map<string, string[]>();
  for (const e of matchedEntities) {
    for (const ref of e.noteRefs) {
      const arr = entitiesByNote.get(ref.id) || [];
      arr.push(e.name);
      entitiesByNote.set(ref.id, arr);
    }
  }

  // ---- 4. Candidate set = union of lexical ∪ semantic ∪ entity-note refs ----
  const candidateIds = new Set<string>();
  for (const l of lexical) candidateIds.add(l.id);
  for (const id of semMap.keys()) candidateIds.add(id);
  for (const id of entitiesByNote.keys()) candidateIds.add(id);

  // ---- 5. PageRank (cached, whole graph incl. semantic edges when present) ----
  const explicitEdges = store.explicitEdges();
  const semanticEdges =
    wantAi && embeddings.hasEmbeddings ? embeddings.semanticEdges(cfg.similarityThreshold, 5) : [];
  const graphEdges = [...explicitEdges, ...semanticEdges];
  const ranks = prCache.get(store, graphEdges);

  // Frequency normalization base: max matched-entity mentions among candidates.
  let maxEntityMentions = 1;
  for (const id of candidateIds) {
    const ents = entitiesByNote.get(id) || [];
    let sum = 0;
    for (const name of ents) {
      const ref = matchedEntities.find((e) => e.name === name)?.noteRefs.find((r) => r.id === id);
      sum += ref?.count || 1;
    }
    maxEntityMentions = Math.max(maxEntityMentions, sum);
  }

  const now = Date.now();
  const results: ExploreResult[] = [];
  for (const id of candidateIds) {
    const meta = store.getMeta(id);
    if (!meta) continue;
    const c = emptyComponents();
    const matchKinds: MatchKind[] = [];

    if (lexMap.has(id)) {
      c.lexical = lexNorm.get(id) ?? 0;
      matchKinds.push("exact");
    }
    if (semMap.has(id)) {
      c.semantic = semMap.get(id) ?? 0;
      if (c.semantic >= 0.55) matchKinds.push("semantic");
    }
    const noteEntities = entitiesByNote.get(id) || [];
    if (noteEntities.length) matchKinds.push("entity");

    const backlinks = store.backlinkCount(id);
    c.backlinks = Math.min(1, backlinks / 5); // saturates at 5 backlinks
    c.pagerank = ranks.get(id) ?? 0;
    c.recency = recencyScore(meta.modified, now);
    // frequency: lexical strength + matched entity mentions, normalized.
    const entMentions = noteEntities.reduce((s, name) => {
      const ref = matchedEntities.find((e) => e.name === name)?.noteRefs.find((r) => r.id === id);
      return s + (ref?.count || 1);
    }, 0);
    c.frequency = Math.min(1, (c.lexical + entMentions / maxEntityMentions) / 2);

    const score = blendScore(c, weights, signals.semantic);
    if (!matchKinds.length) continue; // must match on something

    const why = buildWhy(
      {
        matchKinds,
        components: c,
        backlinkCount: backlinks,
        matchedEntities: [...new Set(noteEntities)],
        modifiedIso: meta.modified,
        aiEnabled: signals.semantic,
      },
      now
    );

    results.push({
      id,
      title: meta.title,
      type: meta.type,
      folder: meta.folder,
      snippet:
        lexical.find((l) => l.id === id)?.snippet ||
        store.getBody(id).replace(/\s+/g, " ").trim().slice(0, 180) + "…",
      score,
      matchKinds,
      why,
      components: c,
    });
  }
  results.sort((a, b) => b.score - a.score);
  const topResults = results.slice(0, 40);

  // ---- 6. Blocks (chunk-level lexical + optional chunk-vector cosine) ----
  const blocks = buildBlocks(q, queryVec, deps, signals.semantic);

  // ---- 7. Entity hits (name-matched + fuzzy) ----
  const entityHits: EntityHit[] = matchedEntities.slice(0, 12).map((e) => {
    const exact = e.name.toLowerCase() === qLower || qLower.includes(e.name.toLowerCase());
    return {
      name: e.name,
      type: e.type,
      mentionCount: e.mentionCount,
      noteRefs: e.noteRefs.slice(0, 8).map((r) => ({ id: r.id, title: r.title })),
      score: exact ? 1 : 0.7,
      why: `${exact ? "Named in your search" : "Related name"} · appears in ${e.mentionCount} ${
        e.mentionCount === 1 ? "note" : "notes"
      }`,
    };
  });

  // ---- 8. Related concepts ("you might have forgotten") ----
  const inResults = new Set(topResults.map((r) => r.id));
  const relatedConcepts = await buildRelatedConcepts(
    q,
    queryVec,
    cfg,
    deps,
    inResults,
    new Set(matchedEntities.map((e) => e.name.toLowerCase())),
    signals.semantic
  );

  // ---- 9. Backlinks of the top result ----
  const backlinksOfTop = topResults.length
    ? store.backlinksOf(topResults[0].id).slice(0, 12).map((b) => ({ id: b.id, title: b.title, context: b.context }))
    : [];

  // ---- 10. Query-centered graph ----
  const graph = buildQueryGraph(q, topResults, deps, {
    maxNodes,
    semanticEdges,
    matchedEntityNames: matchedEntities.map((e) => e.name),
  });

  return {
    query: q,
    results: topResults,
    blocks,
    entities: entityHits,
    relatedConcepts,
    backlinksOfTop,
    graph,
    aiEnabled: wantAi,
    signals,
    notice,
  };
}

/** Chunk-level blocks: lexical hits, re-scored with chunk-vector cosine when AI. */
function buildBlocks(
  q: string,
  queryVec: number[] | null,
  deps: ExploreDeps,
  aiOn: boolean
): BlockResult[] {
  const { store, embeddings } = deps;
  const lexBlocks = store.blockSearch(q, 12);
  // Fold in semantic top-chunks when we have a query vector.
  const semChunks = queryVec ? embeddings.topChunks(queryVec, 12) : [];
  const map = new Map<string, BlockResult>();
  const keyOf = (noteId: string, heading: string, excerpt: string) =>
    `${noteId}::${heading}::${excerpt.slice(0, 40)}`;

  for (const b of lexBlocks) {
    const why = "Contains your words" + (b.heading ? ` · under “${b.heading}”` : "");
    map.set(keyOf(b.noteId, b.heading, b.excerpt), {
      noteId: b.noteId,
      title: b.title,
      heading: b.heading,
      excerpt: b.excerpt,
      score: 0.5 + Math.min(0.5, b.score / 20),
      why,
    });
  }
  if (aiOn) {
    for (const c of semChunks) {
      if (c.score < 0.45) continue;
      const excerpt = c.text.replace(/\s+/g, " ").trim().slice(0, 240);
      const k = keyOf(c.id, c.heading, excerpt);
      const pct = Math.round(c.score * 100);
      const existing = map.get(k);
      const why = `Close meaning match (${pct}%)` + (c.heading ? ` · under “${c.heading}”` : "");
      if (existing) {
        existing.score = Math.max(existing.score, c.score);
        existing.why = existing.why.includes("meaning") ? existing.why : why;
      } else {
        map.set(k, {
          noteId: c.id,
          title: c.title,
          heading: c.heading,
          excerpt,
          score: c.score,
          why,
        });
      }
    }
  }
  return [...map.values()].sort((a, b) => b.score - a.score).slice(0, 8);
}

/**
 * Related concepts = semantic neighbours of the query (notes ∪ entities) NOT
 * already in results. Needs AI + embeddings; keyless returns []. Entity name
 * vectors are ensured (embedded on demand, cached) so this stays quota-aware.
 */
async function buildRelatedConcepts(
  q: string,
  queryVec: number[] | null,
  cfg: Settings,
  deps: ExploreDeps,
  inResults: Set<string>,
  matchedEntityKeys: Set<string>,
  aiOn: boolean
): Promise<RelatedConcept[]> {
  if (!aiOn || !queryVec) return [];
  const { embeddings, entities } = deps;
  const out: RelatedConcept[] = [];

  // Notes: semantic neighbours not already surfaced.
  const semNotes = embeddings.semanticSearch(queryVec, 12, 0.5);
  for (const s of semNotes) {
    if (inResults.has(s.id)) continue;
    out.push({
      kind: "note",
      id: s.id,
      title: s.title,
      type: s.type,
      score: s.score,
      why: `A note you may have forgotten · ${Math.round(s.score * 100)}% related`,
    });
  }

  // Entities: ensure vectors (cache-first), then rank by cosine to the query.
  if (entities.hasEntities) {
    const names = entities.allEntities().map((e) => e.name);
    try {
      await embeddings.ensureEntityVectors(cfg, names);
    } catch {
      // Quota-paused: fall back to whatever entity vectors are already cached.
    }
    const relEnts = embeddings.relatedEntities(queryVec, 10, 0.55);
    for (const re of relEnts) {
      const key = re.name.toLowerCase();
      if (matchedEntityKeys.has(key)) continue; // already a direct entity hit
      const ent = entities.getEntity(re.name);
      out.push({
        kind: "entity",
        id: `entity:${re.name}`,
        title: re.name,
        type: ent?.type,
        score: re.score,
        why: `An idea you may have forgotten · ${Math.round(re.score * 100)}% related`,
      });
    }
  }

  out.sort((a, b) => b.score - a.score);
  // Cap and interleave a little so entities aren't buried.
  return out.slice(0, 10);
}

/**
 * The query-centered subgraph: a virtual "query" node, the top results, their
 * matched entities, and 1-hop neighbours — capped for readability. Edges carry
 * kind + human label.
 */
function buildQueryGraph(
  q: string,
  results: ExploreResult[],
  deps: ExploreDeps,
  opts: {
    maxNodes: number;
    semanticEdges: GraphEdge[];
    matchedEntityNames: string[];
  }
): ExploreGraph {
  const { store, entities } = deps;
  const nodes = new Map<string, ExploreNode>();
  const edges: ExploreEdge[] = [];
  const edgeSeen = new Set<string>();

  const addEdge = (source: string, target: string, kind: ExploreEdge["kind"], score?: number) => {
    if (source === target) return;
    const key = [source, target].sort().join(`::${kind}::`);
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ source, target, kind, label: EDGE_LABEL[kind], score });
  };

  // Virtual query node at the center.
  nodes.set("query", { id: "query", kind: "query", title: q, degree: 0 });

  // Budget: reserve room for query node.
  const noteBudget = Math.max(6, Math.floor((opts.maxNodes - 1) * 0.6));
  const topNotes = results.slice(0, noteBudget);

  for (const r of topNotes) {
    if (!nodes.has(r.id)) {
      nodes.set(r.id, {
        id: r.id,
        kind: "note",
        title: r.title,
        noteType: r.type,
        folder: r.folder,
        tags: store.getMeta(r.id)?.tags || [],
        degree: 0,
        isResult: true,
        why: r.why,
      });
    }
    // Connect the query node to each result with a "related" edge (its match).
    addEdge("query", r.id, r.matchKinds.includes("exact") ? "explicit" : "semantic");
  }

  const noteIdSet = new Set(topNotes.map((r) => r.id));

  // Explicit + semantic edges among the surfaced notes (1-hop within results).
  for (const e of store.explicitEdges()) {
    if (noteIdSet.has(e.source) && noteIdSet.has(e.target)) addEdge(e.source, e.target, "explicit");
  }
  for (const e of opts.semanticEdges) {
    if (noteIdSet.has(e.source) && noteIdSet.has(e.target))
      addEdge(e.source, e.target, "semantic", e.score);
  }
  // Same-project edges (light) between results sharing a top folder.
  const projOf = (folder: string) => (folder || "").split("/")[0] || "Inbox";
  const notesArr = [...noteIdSet];
  for (let i = 0; i < notesArr.length; i++) {
    for (let j = i + 1; j < notesArr.length; j++) {
      const pa = projOf(store.getMeta(notesArr[i])?.folder || "");
      const pb = projOf(store.getMeta(notesArr[j])?.folder || "");
      if (pa !== "Inbox" && pa === pb) addEdge(notesArr[i], notesArr[j], "project");
    }
  }

  // Entities: add matched entities + entities mentioned by surfaced notes, up to budget.
  const entityBudget = opts.maxNodes - nodes.size;
  if (entities.hasEntities && entityBudget > 0) {
    // Priority: query-matched entities first, then entities of top notes.
    const wanted: string[] = [...opts.matchedEntityNames];
    for (const id of noteIdSet) {
      for (const e of entities.entitiesForNote(id)) wanted.push(e.name);
    }
    const seenEnt = new Set<string>();
    for (const name of wanted) {
      if (nodes.size >= opts.maxNodes) break;
      const key = name.toLowerCase();
      if (seenEnt.has(key)) continue;
      seenEnt.add(key);
      const ent = entities.getEntity(name);
      const nodeId = `entity:${name}`;
      // Only include the entity if it connects to a surfaced note.
      const refs = (ent?.noteRefs || []).filter((r) => noteIdSet.has(r.id));
      if (!refs.length && !opts.matchedEntityNames.includes(name)) continue;
      if (!nodes.has(nodeId)) {
        nodes.set(nodeId, {
          id: nodeId,
          kind: "entity",
          title: name,
          entityType: ent?.type,
          degree: 0,
          why: `Mentioned in ${ent?.mentionCount ?? refs.length} ${
            (ent?.mentionCount ?? refs.length) === 1 ? "note" : "notes"
          }`,
        });
      }
      // mentions edges (note → entity)
      for (const r of refs) addEdge(r.id, nodeId, "mentions");
      // If this entity was named in the query, tie it to the query node.
      if (opts.matchedEntityNames.some((n) => n.toLowerCase() === key)) {
        addEdge("query", nodeId, "mentions");
      }
    }

    // entity↔entity co-occurrence among the entities we included.
    const includedEntities = [...nodes.values()].filter((n) => n.kind === "entity");
    const includedKeys = new Set(includedEntities.map((n) => n.title.toLowerCase()));
    for (const co of entities.cooccurrenceEdges(1)) {
      if (includedKeys.has(co.a.toLowerCase()) && includedKeys.has(co.b.toLowerCase())) {
        addEdge(`entity:${co.a}`, `entity:${co.b}`, "cooccurs", co.weight);
      }
    }
  }

  // Degree = incident edges.
  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) || 0) + 1);
    deg.set(e.target, (deg.get(e.target) || 0) + 1);
  }
  for (const [id, node] of nodes) node.degree = deg.get(id) || 0;

  return { nodes: [...nodes.values()], edges };
}

/**
 * Expand a node → its neighbourhood as a graph fragment (same shape). `depth`
 * (1–3) grows concentric rings of notes via BFS over explicit + semantic links,
 * capped at ~maxNodes for readability. For an entity root ("entity:Name") we
 * always do a single hop (its notes + co-occurring entities). Note roots at any
 * depth also attach their entities at the first ring.
 */
export async function expandNode(
  rawId: string,
  cfg: Settings,
  deps: ExploreDeps,
  opts: { depth?: number; maxNodes?: number } = {}
): Promise<ExploreGraph> {
  const { store, embeddings, entities } = deps;
  const depth = Math.max(1, Math.min(3, Math.floor(opts.depth ?? 1)));
  const maxNodes = opts.maxNodes ?? 80;

  const nodes = new Map<string, ExploreNode>();
  const edges: ExploreEdge[] = [];
  const edgeSeen = new Set<string>();
  const addEdge = (source: string, target: string, kind: ExploreEdge["kind"], score?: number) => {
    if (source === target) return;
    if (!nodes.has(source) || !nodes.has(target)) return;
    const key = [source, target].sort().join(`::${kind}::`);
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({ source, target, kind, label: EDGE_LABEL[kind], score });
  };
  const addNote = (id: string, isResult = false) => {
    const meta = store.getMeta(id);
    if (!meta) return false;
    if (!nodes.has(id))
      nodes.set(id, {
        id,
        kind: "note",
        title: meta.title,
        noteType: meta.type,
        folder: meta.folder,
        tags: meta.tags,
        degree: 0,
        isResult,
      });
    return true;
  };
  const addEntity = (name: string) => {
    const nodeId = `entity:${name}`;
    if (!nodes.has(nodeId)) {
      const ent = entities.getEntity(name);
      nodes.set(nodeId, {
        id: nodeId,
        kind: "entity",
        title: name,
        entityType: ent?.type,
        degree: 0,
      });
    }
    return nodeId;
  };

  const wantAi = Boolean((cfg.provider === "openai" ? cfg.openai.apiKey : cfg.gemini.apiKey).trim());
  const atCap = () => nodes.size >= maxNodes;

  // Attach a note's entities (first-ring only, so deep graphs stay legible).
  const attachEntities = (noteId: string) => {
    for (const e of entities.entitiesForNote(noteId)) {
      if (atCap()) break;
      addEntity(e.name);
      addEdge(noteId, `entity:${e.name}`, "mentions");
    }
  };

  if (rawId.startsWith("entity:")) {
    const name = normalizeEntityName(rawId.slice("entity:".length));
    addEntity(name);
    for (const ref of entities.notesForEntity(name)) {
      if (atCap()) break;
      if (addNote(ref.id)) addEdge(ref.id, `entity:${name}`, "mentions");
    }
    for (const nb of entities.neighborsOfEntity(name, 10)) {
      if (atCap()) break;
      addEntity(nb.name);
      addEdge(`entity:${name}`, `entity:${nb.name}`, "cooccurs", nb.weight);
    }
  } else {
    // A note root — BFS over explicit + semantic links, up to `depth` rings.
    if (!addNote(rawId, true)) return { nodes: [], edges: [] };
    let frontier = [rawId];
    const visited = new Set<string>([rawId]);
    for (let ring = 0; ring < depth && frontier.length && !atCap(); ring++) {
      const next: string[] = [];
      for (const id of frontier) {
        if (atCap()) break;
        const meta = store.getMeta(id);
        if (!meta) continue;
        // Explicit links (both directions).
        for (const t of meta.outlinks) {
          if (atCap()) break;
          if (addNote(t)) {
            addEdge(id, t, "explicit");
            if (!visited.has(t)) { visited.add(t); next.push(t); }
          }
        }
        for (const b of store.backlinksOf(id)) {
          if (atCap()) break;
          if (addNote(b.id)) {
            addEdge(b.id, id, "explicit");
            if (!visited.has(b.id)) { visited.add(b.id); next.push(b.id); }
          }
        }
        // Semantic neighbours (AI).
        if (wantAi && embeddings.hasNoteVector(id)) {
          const related = embeddings.relatedFor(id, Math.min(cfg.similarityThreshold, 0.6), 6);
          for (const r of related) {
            if (atCap()) break;
            if (addNote(r.id)) {
              addEdge(id, r.id, "semantic", r.score);
              if (!visited.has(r.id)) { visited.add(r.id); next.push(r.id); }
            }
          }
        }
      }
      frontier = next;
    }
    // Attach entities for the root note only, so growing the depth adds rings of
    // NOTES (not a wall of entity diamonds). Keeps the neighborhood legible.
    attachEntities(rawId);
  }

  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) || 0) + 1);
    deg.set(e.target, (deg.get(e.target) || 0) + 1);
  }
  for (const [id, node] of nodes) node.degree = deg.get(id) || 0;
  return { nodes: [...nodes.values()], edges };
}
