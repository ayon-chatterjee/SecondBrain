import fs from "node:fs";
import type { Settings, RelatedNote, GraphEdge, NoteType, ProviderId } from "../shared/types.ts";
import { EMBEDDINGS_PATH } from "./paths.ts";
import { NoKeyError } from "./providers.ts";
import type { ProviderRouter } from "./router.ts";
import { usableProviders } from "./config.ts";
import { chunkByHeading, hashString } from "./markdown.ts";
import type { VaultStore } from "./vault.ts";

/** The provider that WILL embed, given the current config — first usable one in
 *  the embed chain (gemini→openai). Its model id namespaces the cache so vectors
 *  stay comparable. Returns null if no embedding-capable provider is usable. */
function embedProviderModel(cfg: Settings): { provider: ProviderId; model: string } | null {
  const order: ProviderId[] = ["gemini", "openai"];
  const usable = new Set(usableProviders(cfg));
  for (const id of order) {
    if (usable.has(id)) {
      const model = cfg.providers[id].embeddingModel || "";
      return { provider: id, model };
    }
  }
  return null;
}

interface ChunkVec {
  hash: string;
  heading: string;
  text: string;
  vector: number[];
}

interface NoteEmbedding {
  id: string;
  title: string;
  type: NoteType;
  noteHash: string; // hash of full body — cheap "did anything change" check
  vector: number[]; // mean of chunk vectors
  chunks: ChunkVec[];
}

interface EmbeddingCache {
  model: string;
  provider: string;
  notes: Record<string, NoteEmbedding>;
  /** Cached vectors for entity NAMES (V3), keyed by lowercased name. Kept in the
   *  same cache/model namespace so vectors stay comparable to note vectors. */
  entities?: Record<string, { name: string; vector: number[] }>;
}

function emptyCache(): EmbeddingCache {
  return { model: "", provider: "", notes: {}, entities: {} };
}

function loadCache(): EmbeddingCache {
  try {
    const raw = fs.readFileSync(EMBEDDINGS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed.notes) return emptyCache();
    return parsed;
  } catch {
    return emptyCache();
  }
}

function saveCache(cache: EmbeddingCache): void {
  fs.writeFileSync(EMBEDDINGS_PATH, JSON.stringify(cache), "utf8");
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0,
    na = 0,
    nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function meanVector(vectors: number[][]): number[] {
  if (!vectors.length) return [];
  const dim = vectors[0].length;
  const out = new Array(dim).fill(0);
  for (const v of vectors) for (let i = 0; i < dim; i++) out[i] += v[i] || 0;
  for (let i = 0; i < dim; i++) out[i] /= vectors.length;
  return out;
}

/**
 * The embeddings engine. Holds the in-memory cache and exposes semantic
 * search, related-note lookup, semantic edges, and RAG retrieval.
 */
export class EmbeddingEngine {
  private cache: EmbeddingCache = loadCache();
  public reindexing = false;
  public lastError: string | null = null;
  public lastRun: string | null = null;

  constructor(private store: VaultStore, private router: ProviderRouter) {}

  /** Embed via the router's "embed" chain (gemini→openai, skipping providers
   *  that can't embed). Returns just the vectors; the provider used is tracked
   *  in the router's usage. Throws NoKeyError if no embedding provider usable. */
  private async embed(cfg: Settings, texts: string[]): Promise<number[][]> {
    const { result } = await this.router.runTask(cfg, "embed", (p) => p.embed(texts));
    return result;
  }

  get hasEmbeddings(): boolean {
    return Object.keys(this.cache.notes).length > 0;
  }

  get indexedCount(): number {
    return Object.keys(this.cache.notes).length;
  }

  /** Reset cache when provider/model changes so vectors stay comparable.
   *  Entity-name vectors are cleared too — they must be re-embedded with the
   *  new model to stay comparable to note vectors. */
  private ensureModelMatch(cfg: Settings) {
    // Namespace the cache by the embedding provider that will actually run, so
    // vectors stay comparable when the user switches which one is enabled.
    const pm = embedProviderModel(cfg);
    const provider = pm?.provider ?? cfg.provider;
    const model = pm?.model ?? (cfg.provider === "openai" ? cfg.openai.embeddingModel : cfg.gemini.embeddingModel);
    if (this.cache.model !== model || this.cache.provider !== provider) {
      this.cache = { model, provider, notes: {}, entities: {} };
    }
  }

  /**
   * Re-embed the vault. Only changed chunks are sent to the provider
   * (content-hash cache). Throws NoKeyError if AI is off.
   */
  async reindex(cfg: Settings): Promise<{ embedded: number; reused: number; notes: number }> {
    if (!embedProviderModel(cfg)) throw new NoKeyError(); // no embedding-capable provider usable
    this.reindexing = true;
    this.lastError = null;
    try {
      this.ensureModelMatch(cfg);
      const notes = this.store.allForEmbedding();
      const liveIds = new Set(notes.map((n) => n.id));

      // Drop deleted notes from cache.
      for (const id of Object.keys(this.cache.notes)) {
        if (!liveIds.has(id)) delete this.cache.notes[id];
      }

      // Collect chunks needing embedding across all notes.
      let embedded = 0;
      let reused = 0;
      const pending: { noteId: string; idx: number; text: string }[] = [];
      const scratch: Record<
        string,
        { title: string; type: NoteType; noteHash: string; chunks: (ChunkVec | null)[] }
      > = {};

      for (const n of notes) {
        const noteHash = hashString(n.body);
        const prev = this.cache.notes[n.id];
        const chunks = chunkByHeading(n.body);
        const prevByHash = new Map((prev?.chunks || []).map((c) => [c.hash, c]));
        const arr: (ChunkVec | null)[] = [];
        chunks.forEach((c, idx) => {
          const cached = prevByHash.get(c.hash);
          if (cached) {
            arr.push(cached);
            reused++;
          } else {
            arr.push(null);
            pending.push({ noteId: n.id, idx, text: `${c.heading}\n${c.text}`.trim() });
          }
        });
        scratch[n.id] = { title: n.title, type: n.type, noteHash, chunks: arr };
        // stash raw chunk meta on scratch for later fill
        (scratch[n.id] as any)._meta = chunks;
      }

      // Embed pending in batches.
      if (pending.length) {
        const vectors = await this.embed(cfg, pending.map((p) => p.text));
        pending.forEach((p, i) => {
          const meta = (scratch[p.noteId] as any)._meta[p.idx];
          scratch[p.noteId].chunks[p.idx] = {
            hash: meta.hash,
            heading: meta.heading,
            text: meta.text,
            vector: vectors[i] || [],
          };
          embedded++;
        });
      }

      // Finalize note embeddings.
      const next: Record<string, NoteEmbedding> = {};
      for (const [id, s] of Object.entries(scratch)) {
        const chunkVecs = s.chunks.filter((c): c is ChunkVec => !!c && c.vector.length > 0);
        if (!chunkVecs.length) continue;
        next[id] = {
          id,
          title: s.title,
          type: s.type,
          noteHash: s.noteHash,
          vector: meanVector(chunkVecs.map((c) => c.vector)),
          chunks: chunkVecs,
        };
      }
      this.cache.notes = next;
      saveCache(this.cache);
      this.lastRun = new Date().toISOString();
      return { embedded, reused, notes: Object.keys(next).length };
    } catch (e) {
      if (!(e instanceof NoKeyError)) {
        this.lastError = e instanceof Error ? e.message : String(e);
      }
      throw e;
    } finally {
      this.reindexing = false;
    }
  }

  /** Embed a single query string (for search / ask). Throws NoKeyError. */
  async embedQuery(cfg: Settings, query: string): Promise<number[]> {
    const [v] = await this.embed(cfg, [query]);
    return v || [];
  }

  /** Semantic search over note vectors. Returns id + score, sorted. */
  semanticSearch(queryVec: number[], limit = 10, minScore = 0.5) {
    const out: { id: string; title: string; type: NoteType; score: number }[] = [];
    for (const n of Object.values(this.cache.notes)) {
      const score = cosine(queryVec, n.vector);
      if (score >= minScore) out.push({ id: n.id, title: n.title, type: n.type, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  /** Related notes for a given note id (excludes itself). */
  relatedFor(id: string, threshold: number, limit = 5): RelatedNote[] {
    const self = this.cache.notes[id];
    if (!self) return [];
    const out: RelatedNote[] = [];
    for (const n of Object.values(this.cache.notes)) {
      if (n.id === id) continue;
      const score = cosine(self.vector, n.vector);
      if (score >= threshold) out.push({ id: n.id, title: n.title, type: n.type, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  /** All semantic edges (top-k per note above threshold), de-duplicated. */
  semanticEdges(threshold: number, perNode = 5): GraphEdge[] {
    const ids = Object.keys(this.cache.notes);
    const edges: GraphEdge[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const related = this.relatedFor(id, threshold, perNode);
      for (const r of related) {
        const key = [id, r.id].sort().join("→sem");
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ source: id, target: r.id, kind: "semantic", score: Math.round(r.score * 100) / 100 });
      }
    }
    return edges;
  }

  /** Top-N chunks across the vault most similar to a query vector (for RAG). */
  topChunks(queryVec: number[], n = 8) {
    const scored: { id: string; title: string; heading: string; text: string; score: number }[] = [];
    for (const note of Object.values(this.cache.notes)) {
      for (const c of note.chunks) {
        const score = cosine(queryVec, c.vector);
        scored.push({ id: note.id, title: note.title, heading: c.heading, text: c.text, score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, n);
  }

  // ---- V3: per-note scoring + entity-name vectors ----

  /** Does this note have a cached vector? */
  hasNoteVector(id: string): boolean {
    return !!this.cache.notes[id]?.vector?.length;
  }

  /** Cosine of a query vector against a specific note's vector (0 if missing). */
  scoreNote(queryVec: number[], id: string): number {
    const n = this.cache.notes[id];
    if (!n) return 0;
    return cosine(queryVec, n.vector);
  }

  /** Cosine similarity between two notes' cached vectors, or null if either is
   *  missing a vector (used by resurfacing to diversify picks). */
  similarityBetween(a: string, b: string): number | null {
    const na = this.cache.notes[a];
    const nb = this.cache.notes[b];
    if (!na?.vector?.length || !nb?.vector?.length) return null;
    return cosine(na.vector, nb.vector);
  }

  /**
   * Ensure a cached embedding exists for each given entity name. Only missing
   * ones are embedded (cache-first, one vector per entity), in a single batch.
   * Returns how many were newly embedded. Throws NoKeyError if AI is off — the
   * caller decides whether to swallow it (keyless path degrades quietly).
   */
  async ensureEntityVectors(cfg: Settings, names: string[]): Promise<number> {
    if (!names.length) return 0;
    if (!embedProviderModel(cfg)) throw new NoKeyError();
    this.ensureModelMatch(cfg);
    if (!this.cache.entities) this.cache.entities = {};
    const need: string[] = [];
    for (const name of names) {
      const key = name.toLowerCase();
      if (!this.cache.entities[key]?.vector?.length) need.push(name);
    }
    // Dedupe while preserving one representative display name per key.
    const uniq = new Map<string, string>();
    for (const name of need) if (!uniq.has(name.toLowerCase())) uniq.set(name.toLowerCase(), name);
    const toEmbed = [...uniq.values()];
    if (!toEmbed.length) return 0;
    const vectors = await this.embed(cfg, toEmbed);
    toEmbed.forEach((name, i) => {
      const v = vectors[i];
      if (v?.length) this.cache.entities![name.toLowerCase()] = { name, vector: v };
    });
    saveCache(this.cache);
    return toEmbed.length;
  }

  /** Cached entity-name vector, if present. */
  entityVector(name: string): number[] | undefined {
    return this.cache.entities?.[name.toLowerCase()]?.vector;
  }

  /**
   * Rank cached entity vectors by cosine to a query vector. Used for the
   * "related concepts" discovery lever. Returns names + scores above minScore.
   */
  relatedEntities(queryVec: number[], limit = 10, minScore = 0.5): { name: string; score: number }[] {
    const out: { name: string; score: number }[] = [];
    for (const e of Object.values(this.cache.entities || {})) {
      const score = cosine(queryVec, e.vector);
      if (score >= minScore) out.push({ name: e.name, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }
}
