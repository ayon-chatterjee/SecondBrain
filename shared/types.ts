// Shared types used by both the Express server and the React frontend.

export type NoteType = "note" | "web" | "youtube";

export interface NoteMeta {
  id: string; // relative path from vault root, e.g. "Clippings/My Note.md"
  title: string;
  path: string; // relative path (same as id)
  type: NoteType;
  tags: string[];
  folder: string; // "" for root
  source?: string; // original URL for clippings
  created?: string;
  modified?: string;
  outlinks: string[]; // note ids this note links to (resolved)
  wordCount: number;
}

export interface Note extends NoteMeta {
  body: string; // markdown body (without frontmatter)
  raw: string; // full raw file contents including frontmatter
  frontmatter: Record<string, unknown>;
  backlinks: BacklinkRef[]; // notes that link to this one
  related?: RelatedNote[]; // semantic neighbours (AI)
}

export interface BacklinkRef {
  id: string;
  title: string;
  context?: string; // surrounding text snippet
}

export interface RelatedNote {
  id: string;
  title: string;
  score: number; // cosine similarity 0..1
  type: NoteType;
}

export interface GraphNode {
  id: string;
  title: string;
  type: NoteType;
  degree: number; // connection count (drives node size)
  folder: string;
  tags: string[]; // note's tags (color-by-tag + tag-node linking)
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "explicit" | "semantic";
  score?: number; // for semantic edges
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  aiEnabled: boolean; // whether semantic edges were computed
}

export interface SearchResult {
  id: string;
  title: string;
  type: NoteType;
  snippet: string;
  matchKind: "exact" | "semantic";
  score: number; // relevance (lexical) or similarity (semantic)
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  aiEnabled: boolean;
  notice?: string; // friendly message when AI is off
}

export interface AskSource {
  n: number; // citation number
  id: string;
  title: string;
  type: NoteType;
}

// ---- V5 Multi-provider AI ----

/** The five providers the app can talk to. Gemini & OpenAI are native
 *  (embeddings/audio/video); Groq/Cerebras/OpenRouter are OpenAI-compatible
 *  chat endpoints (Groq also does audio transcription). */
export type ProviderId = "gemini" | "openai" | "groq" | "cerebras" | "openrouter";

/** The AI tasks the router chooses a provider for. */
export type RouterTask =
  | "summarize"
  | "format"
  | "extract-entities"
  | "topic-extract"
  | "capture-structure"
  | "chat-reconstruct"
  | "ask"
  | "dictate"
  | "embed"
  | "video"
  // V7 Intelligence: long-context structured-JSON passes.
  | "report"
  | "analyze"
  | "flashcards"
  | "encyclopedia";

/** Per-provider config. `embeddingModel` only meaningful for gemini/openai. */
export interface ProviderConfig {
  apiKey: string;
  chatModel: string;
  embeddingModel?: string;
  enabled: boolean;
}

export interface Settings {
  /** Legacy "primary provider" — kept for back-compat + test-connection. */
  provider: "gemini" | "openai";
  displayName: string;
  /** Legacy top-level provider blocks — migrated into `providers` on load and
   *  kept in sync so an older build (or a manual config edit) still works. */
  gemini: { apiKey: string; chatModel: string; embeddingModel: string };
  openai: { apiKey: string; chatModel: string; embeddingModel: string };
  /** V5: all five providers, each independently enable-able with its own key. */
  providers: Record<ProviderId, ProviderConfig>;
  /** V5: ordered provider chain per task (manual override). Empty/undefined ⇒
   *  use the smart defaults in the router. */
  routing: Partial<Record<RouterTask, ProviderId[]>>;
  /** V5: master switch for automatic failover. Default true. */
  autoRoute: boolean;
  similarityThreshold: number;
  vaultPath: string;
  notebooklm: { maxSources: number; maxWordsPerSource: number };
  /** Include the Templates/ folder in search & graph results (default false). */
  includeTemplatesInResults: boolean;
  /** Let phones on the same wifi open the app (binds 0.0.0.0). Default OFF. */
  phoneAccess: boolean;
  /** V6: pairing token the browser extension must send to POST /api/capture*.
   *  Generated on first run. Same-origin app requests never need it. */
  captureToken: string;
}

/** Per-provider config as sent to the browser — key masked to a boolean. */
export interface SafeProviderConfig {
  hasKey: boolean;
  chatModel: string;
  embeddingModel?: string;
  enabled: boolean;
}

// Settings as sent to the client — API keys are masked, never leaked in full.
export interface SafeSettings
  extends Omit<Settings, "gemini" | "openai" | "providers"> {
  gemini: { hasKey: boolean; chatModel: string; embeddingModel: string };
  openai: { hasKey: boolean; chatModel: string; embeddingModel: string };
  providers: Record<ProviderId, SafeProviderConfig>;
  aiEnabled: boolean;
}

/** Rolling per-provider usage, surfaced in /api/status for the Settings UI. */
export interface ProviderUsage {
  id: ProviderId;
  /** Successful calls made today (resets at local midnight). */
  callsToday: number;
  /** Last error message seen, if any. */
  lastError: string | null;
  /** "ok" | "rate-limited" | "error" | "idle" — drives the status dot. */
  lastStatus: "ok" | "rate-limited" | "error" | "idle";
  /** Epoch ms this provider is skipped until after a 429 (cooldown), or null. */
  cooldownUntil: number | null;
}

export interface IngestResult {
  ok: boolean;
  note?: NoteMeta;
  message?: string;
  aiEnabled: boolean;
  warnings?: string[];
}

export interface ApiError {
  error: string;
}

// ---- V3 Knowledge Engine ----

export type EntityType =
  | "person"
  | "organization"
  | "product"
  | "technology"
  | "concept"
  | "place"
  | "event"
  | "other";

/** An entity extracted from notes, with the notes that mention it. */
export interface EntityRef {
  name: string;
  type: EntityType;
  mentionCount: number; // total mentions across all notes
  noteRefs: { id: string; title: string; count: number }[];
}

/** Status of the entity index, surfaced in /api/status. */
export interface EntityStatus {
  indexed: number; // notes with cached entities
  total: number; // notes in the vault
  running: boolean; // extraction pass in progress
  pausedForQuota: boolean; // paused after a 429, will auto-resume
  pausedUntil?: number | null; // epoch ms the pause lifts (for the UI)
  lastError?: string | null;
  entityCount: number; // distinct entities known
}

/** The blend components behind a result's score — drives the human "why". */
export interface ScoreComponents {
  semantic: number; // 0..1 cosine similarity to the query
  lexical: number; // 0..1 normalized lexical relevance
  backlinks: number; // 0..1 normalized backlink count
  pagerank: number; // 0..1 normalized graph importance
  recency: number; // 0..1 exp-decay on modified date
  frequency: number; // 0..1 term + entity mention frequency
}

export type MatchKind = "exact" | "semantic" | "entity";

/** One ranked note in an explore response. */
export interface ExploreResult {
  id: string;
  title: string;
  type: NoteType;
  folder: string;
  snippet: string;
  score: number; // blended 0..1
  matchKinds: MatchKind[];
  why: string; // human-readable explanation
  components: ScoreComponents;
}

/** A matching chunk ("block") from within a note. */
export interface BlockResult {
  noteId: string;
  title: string;
  heading: string;
  excerpt: string;
  score: number;
  why: string;
}

/** An entity surfaced by a search, with where it appears. */
export interface EntityHit {
  name: string;
  type: EntityType;
  mentionCount: number;
  noteRefs: { id: string; title: string }[];
  score: number; // match/similarity strength
  why: string;
}

/** A semantic neighbour NOT already in results — "you might have forgotten". */
export interface RelatedConcept {
  kind: "note" | "entity";
  id: string; // note id, or "entity:Name"
  title: string;
  type?: NoteType | EntityType;
  score: number;
  why: string;
}

export type ExploreEdgeKind =
  | "explicit" // real [[wikilink]]
  | "semantic" // AI-suggested relation
  | "mentions" // note → entity
  | "cooccurs" // entity ↔ entity (appears with)
  | "project" // same project
  | "tag"; // note ↔ tag (shared-tag linking, display-only)

export interface ExploreNode {
  id: string; // note id, or "entity:Name", or "tag:name", or "query"
  kind: "query" | "note" | "entity" | "tag";
  title: string;
  noteType?: NoteType; // for note nodes
  entityType?: EntityType; // for entity nodes
  folder?: string;
  tags?: string[]; // for note nodes (color-by-tag + tag-node linking)
  degree: number;
  isResult?: boolean; // among the top ranked results
  why?: string;
}

export interface ExploreEdge {
  source: string;
  target: string;
  kind: ExploreEdgeKind;
  label: string; // human label: "links to", "related (AI)", "mentions", …
  score?: number;
}

export interface ExploreGraph {
  nodes: ExploreNode[];
  edges: ExploreEdge[];
}

/** Which ranking signals were unavailable (keyless / quota-paused / unindexed). */
export interface ExploreSignals {
  semantic: boolean; // embeddings usable for this query
  entities: boolean; // entity index has data
  lexical: boolean; // always true
  links: boolean; // always true
}

/** The one unified response from /api/explore. */
export interface ExploreResponse {
  query: string;
  results: ExploreResult[];
  blocks: BlockResult[];
  entities: EntityHit[];
  relatedConcepts: RelatedConcept[];
  backlinksOfTop: { id: string; title: string; context?: string }[];
  graph: ExploreGraph;
  aiEnabled: boolean;
  signals: ExploreSignals;
  notice?: string;
}
