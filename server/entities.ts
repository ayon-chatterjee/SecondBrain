// Entity layer — per-note AI extraction into an entity graph.
//
// Mirrors embeddings.ts: a content-hash JSON cache in data/entities.json, so
// only changed notes re-extract. Extraction runs through a QuotaGuard so the
// free-tier 429 wall pauses-and-resumes automatically without any manual step,
// and never blocks request handling. Entities live ONLY in data/ — the user's
// .md files are never touched.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./paths.ts";
import { NoKeyError, type ChatMessage, type Provider } from "./providers.ts";
import type { ProviderRouter } from "./router.ts";
import { usableProviders } from "./config.ts";
import { hashString } from "./markdown.ts";
import { QuotaGuard, isQuotaError } from "./quota.ts";
import type { VaultStore } from "./vault.ts";
import type {
  Settings,
  EntityType,
  EntityRef,
  EntityStatus,
  GraphEdge,
} from "../shared/types.ts";

export const ENTITIES_PATH = path.join(DATA_DIR, "entities.json");

const ENTITY_TYPES: EntityType[] = [
  "person",
  "organization",
  "product",
  "technology",
  "concept",
  "place",
  "event",
  "other",
];

interface NoteEntities {
  id: string;
  title: string;
  noteHash: string; // hash of body — cheap "did anything change" check
  entities: { name: string; type: EntityType }[]; // ≤12, normalized
}

interface EntityCache {
  provider: string;
  model: string;
  notes: Record<string, NoteEntities>;
}

function emptyCache(): EntityCache {
  return { provider: "", model: "", notes: {} };
}

function loadCache(): EntityCache {
  try {
    const parsed = JSON.parse(fs.readFileSync(ENTITIES_PATH, "utf8"));
    if (!parsed.notes) return emptyCache();
    return parsed;
  } catch {
    return emptyCache();
  }
}

function saveCache(cache: EntityCache): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ENTITIES_PATH, JSON.stringify(cache), "utf8");
}

/** Normalize an entity name: trim, collapse spaces, strip trailing punctuation,
 *  singularize obvious plurals. Case is preserved for display; matching is
 *  done case-insensitively by callers. */
export function normalizeEntityName(raw: string): string {
  let n = String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^[\s"'“”‘’(*_#-]+|[\s"'“”‘’)*_#.,;:]+$/g, "")
    .trim();
  if (n.length > 60) n = n.slice(0, 60).trim();
  // Singularize only clear, safe cases (avoid "analysis" → "analysi").
  if (/[a-z]{4,}s$/.test(n) && !/(ss|us|is|ics| news|series|species)$/i.test(n)) {
    // e.g. "customers" → "customer"; leave "process" alone (ends in "ss").
    if (/[^aeiou]s$/i.test(n) && !/[^aeiou]es$/i.test(n)) n = n.replace(/s$/i, "");
  }
  return n;
}

const KEY_OF = (name: string) => normalizeEntityName(name).toLowerCase();

function coerceType(t: unknown): EntityType {
  const s = String(t || "").toLowerCase().trim();
  return (ENTITY_TYPES as string[]).includes(s) ? (s as EntityType) : "other";
}

const SYSTEM_RULES = [
  "You extract the key named entities from a note for a personal knowledge graph.",
  "Return STRICT JSON only (no prose, no code fences) of the form:",
  '{ "entities": [ { "name": "…", "type": "…" } ] }',
  "",
  "RULES:",
  "- type MUST be exactly one of: person, organization, product, technology, concept, place, event, other.",
  "- Include the note's genuinely important entities only — real people, orgs, products, technologies, named concepts/methods, places, events. Skip filler and generic words.",
  '- "concept" covers named ideas, frameworks, methods, or topics (e.g. "RFM segmentation", "Zettelkasten", "demand forecasting").',
  "- Normalize names: proper casing, singular where natural, no surrounding quotes or markdown.",
  "- Return AT MOST 12 entities, most important first. Deduplicate.",
  "- If the note has no meaningful entities, return { \"entities\": [] }.",
];

/** Build extraction messages for one note. Body is capped for cost/limits. */
export function buildEntityMessages(title: string, body: string): ChatMessage[] {
  const capped = body.length > 12000 ? body.slice(0, 12000) : body;
  return [
    { role: "system", content: SYSTEM_RULES.join("\n") },
    {
      role: "user",
      content: `Note title: ${title}\n\nNote content:\n\n${capped}`,
    },
  ];
}

/** Parse a raw model response into a clean, capped, de-duplicated entity list.
 *  Exported for unit testing with stubbed provider output. */
export function parseEntityResponse(raw: string): { name: string; type: EntityType }[] {
  const cleaned = stripFences(raw).trim();
  let data: any;
  try {
    data = JSON.parse(cleaned);
  } catch {
    // Try to salvage the first {...} block.
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) return [];
    try {
      data = JSON.parse(m[0]);
    } catch {
      return [];
    }
  }
  const arr = Array.isArray(data?.entities) ? data.entities : Array.isArray(data) ? data : [];
  const out: { name: string; type: EntityType }[] = [];
  const seen = new Set<string>();
  for (const e of arr) {
    const name = normalizeEntityName(e?.name ?? e?.entity ?? "");
    if (!name || name.length < 2) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, type: coerceType(e?.type) });
    if (out.length >= 12) break;
  }
  return out;
}

function stripFences(s: string): string {
  return s
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * The entity engine. Holds the cache, runs the background extraction pass via a
 * QuotaGuard, and exposes derived views (entity list with refs, note↔entity and
 * entity↔entity edges).
 */
export class EntityEngine {
  private cache: EntityCache = loadCache();
  private guard = new QuotaGuard();
  public lastError: string | null = null;
  public lastRun: string | null = null;

  // The router runs extraction through the "extract-entities" chain (with
  // failover). A provider factory stays injectable so existing tests can stub
  // the AI without a live key; when set, it takes precedence over the router.
  constructor(
    private store: VaultStore,
    private router: ProviderRouter,
    private providerFactory?: (cfg: Settings) => Provider
  ) {}

  get pausedForQuota(): boolean {
    return this.guard.isPaused;
  }

  get running(): boolean {
    return this.guard.isRunning;
  }

  get indexedCount(): number {
    // Count only notes still present in the vault.
    let n = 0;
    for (const id of Object.keys(this.cache.notes)) if (this.store.has(id)) n++;
    return n;
  }

  get hasEntities(): boolean {
    return this.indexedCount > 0;
  }

  status(_cfg: Settings): EntityStatus {
    // Cheap distinct-entity count.
    const names = new Set<string>();
    for (const id of Object.keys(this.cache.notes)) {
      if (!this.store.has(id)) continue;
      for (const e of this.cache.notes[id].entities) names.add(KEY_OF(e.name));
    }
    return {
      indexed: this.indexedCount,
      total: this.store.count(),
      running: this.running,
      pausedForQuota: this.pausedForQuota,
      pausedUntil: this.guard.pausedUntilMs,
      lastError: this.lastError,
      entityCount: names.size,
    };
  }

  /** Entity JSON is portable across chat models, and the router may extract via
   *  any enabled provider, so we no longer reset the cache per-provider. We only
   *  reset if a legacy cache from a single-model run is present (one-time). */
  private ensureModelMatch(_cfg: Settings) {
    if (this.cache.provider !== "router") {
      // Preserve existing extractions — they're model-agnostic JSON. Just tag
      // the cache as router-managed so we stop churning it on provider switch.
      this.cache = { provider: "router", model: "multi", notes: this.cache.notes || {} };
      saveCache(this.cache);
    }
  }

  /** Whether AI can run at all (any usable provider, or an injected stub). */
  private aiUsable(cfg: Settings): boolean {
    if (this.providerFactory) {
      try {
        this.providerFactory(cfg);
        return true;
      } catch {
        return false;
      }
    }
    return usableProviders(cfg).length > 0;
  }

  /**
   * Kick off (or continue) a background extraction pass. Returns immediately.
   * Only notes whose body hash changed (or are missing) are queued. Safe to
   * call repeatedly — already-queued/cached notes are skipped. `force` clears
   * the cache first (full rebuild). Throws NoKeyError synchronously if AI off.
   */
  startExtraction(cfg: Settings, opts: { force?: boolean } = {}): { queued: number } {
    // Validate a provider exists up front (throws NoKeyError if none usable).
    if (!this.aiUsable(cfg)) throw new NoKeyError();
    this.ensureModelMatch(cfg);
    if (opts.force) {
      this.cache.notes = {};
      this.guard.clear();
      saveCache(this.cache);
    }

    const notes = this.store.allForEmbedding(); // {id,title,body,type}
    const live = new Set(notes.map((n) => n.id));
    // Drop deleted notes from cache.
    let dropped = false;
    for (const id of Object.keys(this.cache.notes)) {
      if (!live.has(id)) {
        delete this.cache.notes[id];
        dropped = true;
      }
    }
    if (dropped) saveCache(this.cache);

    let queued = 0;
    for (const n of notes) {
      const noteHash = hashString(n.body);
      const prev = this.cache.notes[n.id];
      if (prev && prev.noteHash === noteHash) continue; // unchanged → skip
      queued++;
      // Fire-and-forget onto the guarded lane. Errors are logged, not thrown.
      this.guard
        .enqueue(async () => {
          await this.extractOne(cfg, n.id, n.title, n.body, noteHash);
        })
        .catch((e) => {
          if (!(e instanceof NoKeyError) && !isQuotaError(e)) {
            this.lastError = e instanceof Error ? e.message : String(e);
          }
        });
    }
    return { queued };
  }

  private async extractOne(
    cfg: Settings,
    id: string,
    title: string,
    body: string,
    noteHash: string
  ): Promise<void> {
    const messages = buildEntityMessages(title, body);
    // Injected stub (tests) bypasses the router; otherwise route with failover.
    const raw = this.providerFactory
      ? await this.providerFactory(cfg).complete(messages)
      : (await this.router.runTask(cfg, "extract-entities", (p) => p.complete(messages))).result;
    const entities = parseEntityResponse(raw);
    // Only persist if the note still exists and hasn't changed under us.
    if (!this.store.has(id)) return;
    this.cache.notes[id] = { id, title, noteHash, entities };
    this.lastError = null;
    this.lastRun = new Date().toISOString();
    saveCache(this.cache);
  }

  /** Entities for a single note (from cache). */
  entitiesForNote(id: string): { name: string; type: EntityType }[] {
    return this.cache.notes[id]?.entities || [];
  }

  /**
   * Full entity list with per-entity note refs and mention counts. Mention
   * count here = number of notes referencing the entity (a stable, cheap proxy;
   * per-note "count" is 1 unless the note lists it multiple times, which we
   * dedupe, so it's effectively note frequency). Cached derivation is cheap
   * enough to compute on demand.
   */
  allEntities(): EntityRef[] {
    const map = new Map<string, EntityRef>();
    for (const [id, ne] of Object.entries(this.cache.notes)) {
      if (!this.store.has(id)) continue;
      const title = this.store.getMeta(id)?.title || ne.title;
      for (const e of ne.entities) {
        const key = KEY_OF(e.name);
        let ref = map.get(key);
        if (!ref) {
          ref = { name: e.name, type: e.type, mentionCount: 0, noteRefs: [] };
          map.set(key, ref);
        }
        ref.mentionCount++;
        ref.noteRefs.push({ id, title, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.mentionCount - a.mentionCount);
  }

  /** Look up one entity by (normalized) name. */
  getEntity(name: string): EntityRef | undefined {
    const key = KEY_OF(name);
    return this.allEntities().find((e) => KEY_OF(e.name) === key);
  }

  /** note→entity "mentions" edges as graph edges (entity id = "entity:Name"). */
  mentionEdges(): GraphEdge[] {
    const edges: GraphEdge[] = [];
    for (const [id, ne] of Object.entries(this.cache.notes)) {
      if (!this.store.has(id)) continue;
      for (const e of ne.entities) {
        edges.push({ source: id, target: `entity:${e.name}`, kind: "explicit" });
      }
    }
    return edges;
  }

  /**
   * entity↔entity co-occurrence edges. Weight = number of notes in which both
   * appear. Only pairs sharing ≥1 note are emitted.
   */
  cooccurrenceEdges(minShared = 1): { a: string; b: string; weight: number }[] {
    // For each note, all entity pairs co-occur once.
    const pair = new Map<string, number>();
    const nameOf = new Map<string, string>(); // key → display name
    for (const [id, ne] of Object.entries(this.cache.notes)) {
      if (!this.store.has(id)) continue;
      const keys = [...new Set(ne.entities.map((e) => KEY_OF(e.name)))];
      for (const e of ne.entities) nameOf.set(KEY_OF(e.name), e.name);
      for (let i = 0; i < keys.length; i++) {
        for (let j = i + 1; j < keys.length; j++) {
          const [a, b] = [keys[i], keys[j]].sort();
          const k = `${a} ${b}`;
          pair.set(k, (pair.get(k) || 0) + 1);
        }
      }
    }
    const out: { a: string; b: string; weight: number }[] = [];
    for (const [k, weight] of pair) {
      if (weight < minShared) continue;
      const [a, b] = k.split(" ");
      out.push({ a: nameOf.get(a) || a, b: nameOf.get(b) || b, weight });
    }
    return out.sort((x, y) => y.weight - x.weight);
  }

  /** Entities that co-occur with a given entity, by shared-note weight. */
  neighborsOfEntity(name: string, limit = 12): { name: string; weight: number }[] {
    const key = KEY_OF(name);
    const out: { name: string; weight: number }[] = [];
    for (const e of this.cooccurrenceEdges()) {
      if (KEY_OF(e.a) === key) out.push({ name: e.b, weight: e.weight });
      else if (KEY_OF(e.b) === key) out.push({ name: e.a, weight: e.weight });
    }
    out.sort((a, b) => b.weight - a.weight);
    return out.slice(0, limit);
  }

  /** Notes that mention a given entity. */
  notesForEntity(name: string): { id: string; title: string }[] {
    const key = KEY_OF(name);
    const out: { id: string; title: string }[] = [];
    for (const [id, ne] of Object.entries(this.cache.notes)) {
      if (!this.store.has(id)) continue;
      if (ne.entities.some((e) => KEY_OF(e.name) === key)) {
        out.push({ id, title: this.store.getMeta(id)?.title || ne.title });
      }
    }
    return out;
  }
}
