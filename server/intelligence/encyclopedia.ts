// V7 Intelligence — encyclopedia.ts
//
// A personal, self-maintaining encyclopedia. For every "major" entity in the
// knowledge graph (from entities.ts, mentioned in ≥ MENTION_THRESHOLD notes) we
// generate and maintain an **encyclopedia note** in an `Encyclopedia/` folder.
// Each page aggregates what YOUR notes say about the entity:
//   • what it is (a short definition, grounded in your notes),
//   • why it matters to you,
//   • where it appears (links to the source notes),
//   • related entities (links),
//   • your take (the throughline across your notes).
//
// Design mirrors entities.ts / embeddings.ts:
//   • Incremental: we content-hash the concatenated source refs (the entity's
//     note ids + each note's body hash + the related-entity set). Only when that
//     hash changes do we (re)generate — an unchanged entity costs nothing.
//   • Quota-guarded: generation runs on a QuotaGuard lane (sequential, paced,
//     auto-pausing on a 429 and resuming when the cooldown lifts). It never
//     blocks request handling.
//   • Keyless-friendly: with no usable provider, generation throws NoKeyError
//     (callers degrade to a friendly "needs AI"), but LISTING pages and STATUS
//     counts work with no key at all — they just read notes + the cache.
//
// The cache lives in data/encyclopedia.json. Encyclopedia notes are NEW notes
// the app owns; the user's other .md files are never touched.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../paths.ts";
import { NoKeyError } from "../providers.ts";
import type { ProviderRouter } from "../router.ts";
import { usableProviders } from "../config.ts";
import { hashString } from "../markdown.ts";
import { QuotaGuard, isQuotaError } from "../quota.ts";
import { sanitizeFilename } from "../vault.ts";
import type { VaultStore } from "../vault.ts";
import type { EntityEngine } from "../entities.ts";
import { parseJsonReply } from "./shared.ts";
import type { Settings, EntityType, EntityRef } from "../../shared/types.ts";

export const ENCYCLOPEDIA_DIR = "Encyclopedia";
export const ENCYCLOPEDIA_PATH = path.join(DATA_DIR, "encyclopedia.json");

// An entity earns an encyclopedia page once it's referenced by at least this
// many notes — below that there isn't enough to aggregate into an article.
export const MENTION_THRESHOLD = 2;

// Bounds kept small so a full rebuild stays well within free-tier context/quota.
const MAX_SOURCE_NOTES = 12; // source excerpts sent to the model per entity
const EXCERPT = 600; // chars per source excerpt
const MAX_RELATED = 8; // related entities offered to the model

// ---- the structured article the model returns --------------------------------

export interface EncyclopediaContent {
  definition: string; // what it is, grounded in the notes
  whyItMatters: string; // why it matters to the user
  yourTake: string; // the throughline across the notes
  appearances: { id: string; title: string }[]; // source notes (links)
  related: string[]; // related entity names (links)
}

const EMPTY_CONTENT: EncyclopediaContent = {
  definition: "",
  whyItMatters: "",
  yourTake: "",
  appearances: [],
  related: [],
};

export interface GeneratedPage {
  id: string; // note id (relative path)
  entity: string;
  entityType: EntityType;
  content: EncyclopediaContent;
  via?: string; // provider that answered
}

export interface EncyclopediaListItem {
  id: string;
  title: string;
  entity: string;
  entityType: EntityType;
  updated?: string;
  mentionCount?: number;
}

export interface EncyclopediaStatus {
  total: number; // eligible entities (≥ threshold)
  generated: number; // eligible entities with an up-to-date page
  stale: number; // eligible entities whose page is missing or out of date
  running: boolean; // a generation pass is in flight
  pausedForQuota: boolean; // paused after a 429, will resume on its own
  pausedUntil?: number | null;
  lastError?: string | null;
}

// ---- disk cache: entity key → source hash of the last generation --------------

interface PageRecord {
  entity: string; // display name at last generation
  entityType: EntityType;
  sourceHash: string; // hash of the concatenated source refs
  noteId: string; // the encyclopedia note we wrote
  updated: string; // ISO timestamp of last generation
}

interface Cache {
  version: number;
  pages: Record<string, PageRecord>; // keyed by lowercased entity name
}

function emptyCache(): Cache {
  return { version: 1, pages: {} };
}

function loadCache(cachePath: string): Cache {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.pages) return emptyCache();
    return parsed as Cache;
  } catch {
    return emptyCache();
  }
}

function saveCache(cachePath: string, cache: Cache): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(cache), "utf8");
}

const KEY_OF = (name: string) => name.trim().toLowerCase();

/** True for the app's own encyclopedia notes — never used as source material
 *  (prevents a page from citing itself once extraction runs over it). */
const isEncyclopediaNote = (id: string) => id.startsWith(ENCYCLOPEDIA_DIR + "/");

// ---- prompt + parsing (exported for stub-provider unit tests) ----------------

const SYSTEM_PROMPT =
  "You are building a personal encyclopedia entry about ONE entity, using ONLY what the person's own " +
  "notes say about it. Reply with STRICT JSON of this exact shape (no prose, no code fences): " +
  '{"definition":"..","whyItMatters":"..","yourTake":"..","related":["..",".."]}. ' +
  "definition: 1–3 plain sentences on what the entity is, grounded in the notes. " +
  "whyItMatters: 1–2 sentences on why it matters to THIS person, based on how it shows up in their notes. " +
  "yourTake: 1–3 sentences capturing the throughline of the person's own thinking about it across the notes. " +
  "related: up to 6 of the most relevant related entity names, chosen ONLY from the provided candidate list " +
  "(exactly as written); use [] if none fit. Be specific and concrete to the notes; never invent facts. " +
  "If the notes say little, keep it short and honest rather than padding.";

/** Build the digest of an entity's source notes for the model. */
export function buildEncyclopediaMessages(
  entity: string,
  entityType: EntityType,
  sources: { id: string; title: string; excerpt: string }[],
  relatedCandidates: string[]
): { role: "system" | "user"; content: string }[] {
  const srcLines = sources
    .map((s, i) => `${i + 1}. "${s.title}": ${s.excerpt}`)
    .join("\n");
  const related = relatedCandidates.length ? relatedCandidates.join(", ") : "(none)";
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content:
        `Entity: ${entity}\nType: ${entityType}\n\n` +
        `Candidate related entities (choose ONLY from these for "related"): ${related}\n\n` +
        `Passages from your notes that mention "${entity}":\n\n${srcLines}`,
    },
  ];
}

/** Coerce a parsed model reply into a valid EncyclopediaContent. related is
 *  filtered down to the offered candidates so the model can't hallucinate links. */
export function normalizeEncyclopediaContent(
  parsed: any,
  relatedCandidates: string[]
): Pick<EncyclopediaContent, "definition" | "whyItMatters" | "yourTake" | "related"> {
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const candSet = new Map(relatedCandidates.map((c) => [c.toLowerCase(), c] as const));
  const related: string[] = [];
  if (Array.isArray(parsed?.related)) {
    for (const raw of parsed.related) {
      const key = String(raw).trim().toLowerCase();
      const canon = candSet.get(key);
      if (canon && !related.includes(canon)) related.push(canon);
      if (related.length >= 6) break;
    }
  }
  return {
    definition: str(parsed?.definition),
    whyItMatters: str(parsed?.whyItMatters),
    yourTake: str(parsed?.yourTake),
    related,
  };
}

// ---- source gathering + hashing ----------------------------------------------

/** The stable "source signature" for an entity: which notes reference it, each
 *  note's current body hash, and the related-entity set. Any change here (a
 *  source edit, a new/removed reference, a shifted neighbour) invalidates the
 *  cached page and schedules a regeneration. */
export function sourceHashFor(
  store: VaultStore,
  entities: EntityEngine,
  ref: EntityRef
): string {
  const noteParts = [...ref.noteRefs]
    .map((r) => r.id)
    .filter((id) => !isEncyclopediaNote(id))
    .sort()
    .map((id) => {
      const body = store.get(id)?.body ?? "";
      return `${id}:${hashString(body)}`;
    });
  const related = entities
    .neighborsOfEntity(ref.name, MAX_RELATED)
    .map((n) => KEY_OF(n.name))
    .sort();
  return hashString(
    `${KEY_OF(ref.name)}|${ref.type}|${noteParts.join(",")}|rel:${related.join(",")}`
  );
}

/** The eligible entities for the encyclopedia (≥ threshold references), counting
 *  only real notes — an entity's own encyclopedia page never counts toward its
 *  eligibility, so a page can't keep itself alive after its sources shrink. */
export function eligibleEntities(entities: EntityEngine): EntityRef[] {
  return entities
    .allEntities()
    .filter(
      (e) => e.noteRefs.filter((r) => !isEncyclopediaNote(r.id)).length >= MENTION_THRESHOLD
    );
}

/** Deterministic note id for an entity's page. */
export function pageIdFor(entity: string): string {
  const safe = sanitizeFilename(entity) || "Untitled";
  return path.posix.join(ENCYCLOPEDIA_DIR, `${safe}.md`);
}

// ---- markdown rendering -------------------------------------------------------

/** Render an encyclopedia note. Links use [[wikilinks]] by title so they resolve
 *  in the editor/graph; frontmatter marks it for the lister + status. */
export function renderEncyclopediaMarkdown(
  entity: string,
  entityType: EntityType,
  content: EncyclopediaContent,
  store: VaultStore
): string {
  const updated = new Date().toISOString();
  const appearances = content.appearances.length
    ? content.appearances
        .map((a) => {
          const title = store.getMeta(a.id)?.title || a.title;
          return `- [[${title}]]`;
        })
        .join("\n")
    : "_No source notes found._";
  const related = content.related.length
    ? content.related.map((r) => `[[${r}]]`).join(" · ")
    : "_None yet._";

  const para = (s: string, fallback: string): string => (s.trim() ? s.trim() : fallback);

  // Escape the entity for the YAML value (quote it; the name can contain colons).
  const yamlEntity = JSON.stringify(entity);

  const fm =
    `---\n` +
    `type: encyclopedia\n` +
    `entity: ${yamlEntity}\n` +
    `entity_type: ${entityType}\n` +
    `updated: ${updated.slice(0, 10)}\n` +
    `tags: [encyclopedia]\n` +
    `---\n\n`;

  return (
    fm +
    `# ${entity}\n\n` +
    `_An evolving page your notes wrote about ${entity}. Updated ${updated.slice(0, 10)}._\n\n` +
    `## What it is\n\n${para(content.definition, "_Not enough in your notes yet to define this._")}\n\n` +
    `## Why it matters to you\n\n${para(content.whyItMatters, "_Still emerging from your notes._")}\n\n` +
    `## Where it appears\n\n${appearances}\n\n` +
    `## Related\n\n${related}\n\n` +
    `## Your take\n\n${para(content.yourTake, "_You haven't landed on a clear take yet._")}\n`
  );
}

// ---- the engine ---------------------------------------------------------------

/**
 * The encyclopedia engine. Holds the source-hash cache, runs generation on a
 * QuotaGuard lane, and exposes list/status views that work with no AI key.
 * A provider factory stays injectable so tests can stub the AI.
 */
export interface EncyclopediaEngineOptions {
  /** Test hook: (cfg, messages) => raw JSON string. Bypasses the router. */
  completeStub?: (
    cfg: Settings,
    messages: { role: "system" | "user"; content: string }[]
  ) => Promise<string>;
  /** Test hook: where the source-hash cache is persisted. */
  cachePath?: string;
  /** Test hook: QuotaGuard tuning (short pauses/intervals for fast tests). */
  guardOptions?: ConstructorParameters<typeof QuotaGuard>[0];
}

export class EncyclopediaEngine {
  private cachePath: string;
  private cache: Cache;
  private guard: QuotaGuard;
  private completeStub?: EncyclopediaEngineOptions["completeStub"];
  public lastError: string | null = null;
  public lastRun: string | null = null;
  // Entities currently queued/generating, so repeat calls don't double-enqueue.
  private inFlight = new Set<string>();

  constructor(
    private store: VaultStore,
    private entities: EntityEngine,
    private router: ProviderRouter,
    opts: EncyclopediaEngineOptions = {}
  ) {
    this.cachePath = opts.cachePath ?? ENCYCLOPEDIA_PATH;
    this.cache = loadCache(this.cachePath);
    this.guard = new QuotaGuard(opts.guardOptions);
    this.completeStub = opts.completeStub;
  }

  get pausedForQuota(): boolean {
    return this.guard.isPaused;
  }

  get running(): boolean {
    return this.guard.isRunning;
  }

  /** Whether AI can run at all (a usable provider, or an injected stub). */
  private aiUsable(cfg: Settings): boolean {
    if (this.completeStub) return true;
    return usableProviders(cfg).length > 0;
  }

  /** Is the cached page for this entity current for the given source hash AND
   *  does the note still exist on disk? */
  private isFresh(key: string, sourceHash: string): boolean {
    const rec = this.cache.pages[key];
    if (!rec || rec.sourceHash !== sourceHash) return false;
    return this.store.has(rec.noteId);
  }

  /**
   * Queue (re)generation for every eligible entity whose page is missing or
   * stale. Cheap + idempotent: unchanged entities are skipped via the source
   * hash; already-queued ones aren't re-queued. Fire-and-forget onto the guard.
   * Throws NoKeyError synchronously if AI is off (caller degrades). Returns the
   * number of pages queued this call.
   */
  rebuild(cfg: Settings, opts: { force?: boolean } = {}): { queued: number } {
    if (!this.aiUsable(cfg)) throw new NoKeyError();
    if (opts.force) {
      this.cache.pages = {};
      this.guard.clear();
      this.inFlight.clear();
      saveCache(this.cachePath, this.cache);
    }

    const eligible = eligibleEntities(this.entities);
    let queued = 0;
    for (const ref of eligible) {
      const key = KEY_OF(ref.name);
      if (this.inFlight.has(key)) continue;
      const sourceHash = sourceHashFor(this.store, this.entities, ref);
      if (!opts.force && this.isFresh(key, sourceHash)) continue;
      queued++;
      this.inFlight.add(key);
      this.guard
        .enqueue(async () => {
          await this.generateOne(cfg, ref, sourceHash);
        })
        .catch((e) => {
          if (!(e instanceof NoKeyError) && !isQuotaError(e)) {
            this.lastError = e instanceof Error ? e.message : String(e);
          }
        })
        .finally(() => this.inFlight.delete(key));
    }
    return { queued };
  }

  /** Generate + save one entity's page. */
  private async generateOne(cfg: Settings, ref: EntityRef, sourceHash: string): Promise<void> {
    const { content, via } = await this.buildContent(cfg, ref);
    const md = renderEncyclopediaMarkdown(ref.name, ref.type, content, this.store);
    const id = pageIdFor(ref.name);
    this.store.write(id, md);

    this.cache.pages[KEY_OF(ref.name)] = {
      entity: ref.name,
      entityType: ref.type,
      sourceHash,
      noteId: id,
      updated: new Date().toISOString(),
    };
    this.lastError = null;
    this.lastRun = new Date().toISOString();
    saveCache(this.cachePath, this.cache);
    void via; // provider id is available for logging if desired
  }

  /**
   * Generate the structured content for one entity WITHOUT saving a note.
   * Used by generateOne and by the on-demand single-entity route. Throws
   * NoKeyError if AI is unavailable.
   */
  async buildContent(cfg: Settings, ref: EntityRef): Promise<{ content: EncyclopediaContent; via?: string }> {
    if (!this.aiUsable(cfg)) throw new NoKeyError();

    // Gather source excerpts (most-referenced notes first, capped). The entity's
    // own encyclopedia page is excluded so a page never cites itself.
    const notes = this.entities
      .notesForEntity(ref.name)
      .filter((n) => !isEncyclopediaNote(n.id))
      .slice(0, MAX_SOURCE_NOTES);
    const sources = notes.map((n) => {
      const body = (this.store.get(n.id)?.body || "").replace(/\s+/g, " ").trim().slice(0, EXCERPT);
      return { id: n.id, title: n.title, excerpt: body };
    });
    const relatedCandidates = this.entities
      .neighborsOfEntity(ref.name, MAX_RELATED)
      .map((n) => n.name);

    const messages = buildEncyclopediaMessages(ref.name, ref.type, sources, relatedCandidates);

    let raw: string;
    let via: string | undefined;
    if (this.completeStub) {
      raw = await this.completeStub(cfg, messages);
    } else {
      const out = await this.router.runTask(cfg, "encyclopedia", (p) =>
        p.complete(messages, { timeoutMs: 90_000 })
      );
      raw = out.result;
      via = out.providerId;
    }

    const norm = normalizeEncyclopediaContent(parseJsonReply(raw), relatedCandidates);
    const content: EncyclopediaContent = {
      ...EMPTY_CONTENT,
      ...norm,
      appearances: notes.map((n) => ({ id: n.id, title: n.title })),
    };
    return { content, via };
  }

  /**
   * Generate + save a single entity's page on demand (route helper). Returns the
   * saved page. Throws NoKeyError if AI is off, or Error if the entity is
   * unknown. Bypasses the freshness check so an explicit request always refreshes.
   */
  async generateForEntity(cfg: Settings, entityName: string): Promise<GeneratedPage> {
    const ref = this.entities.getEntity(entityName);
    if (!ref) throw new Error(`No entity named "${entityName}" is known yet.`);
    const sourceHash = sourceHashFor(this.store, this.entities, ref);
    const { content, via } = await this.buildContent(cfg, ref);
    const md = renderEncyclopediaMarkdown(ref.name, ref.type, content, this.store);
    const id = pageIdFor(ref.name);
    this.store.write(id, md);
    this.cache.pages[KEY_OF(ref.name)] = {
      entity: ref.name,
      entityType: ref.type,
      sourceHash,
      noteId: id,
      updated: new Date().toISOString(),
    };
    this.lastRun = new Date().toISOString();
    saveCache(this.cachePath, this.cache);
    return { id, entity: ref.name, entityType: ref.type, content, via };
  }

  /** The encyclopedia note id for an entity, if one exists on disk. Keyless and
   *  case-insensitive on the entity name. */
  pageIdForEntity(entityName: string): string | null {
    const key = KEY_OF(entityName);
    const rec = this.cache.pages[key];
    if (rec && this.store.has(rec.noteId)) return rec.noteId;
    // Fall back to the on-disk pages (covers a page written before the cache
    // existed, or a cache wipe). Match by the page's `entity` frontmatter, then
    // by the note title, both case-insensitively.
    const hit = this.list().find(
      (p) => KEY_OF(p.entity) === key || KEY_OF(p.title) === key
    );
    return hit ? hit.id : null;
  }

  /**
   * List all encyclopedia pages currently on disk, newest-updated first. Keyless:
   * reads note frontmatter directly, so it works with no AI key and even if the
   * cache is empty. Enriched with the live mention count where known.
   */
  list(): EncyclopediaListItem[] {
    const byEntity = new Map<string, EntityRef>();
    try {
      for (const e of this.entities.allEntities()) byEntity.set(KEY_OF(e.name), e);
    } catch {
      /* entities may be empty — that's fine */
    }
    return this.store
      .list()
      .filter((n) => n.id.startsWith(ENCYCLOPEDIA_DIR + "/"))
      .map((n) => {
        const full = this.store.get(n.id);
        const fm = (full?.frontmatter || {}) as Record<string, unknown>;
        const entity = typeof fm.entity === "string" && fm.entity.trim() ? fm.entity : n.title;
        const entityType = coerceEntityType(fm.entity_type);
        const updated = typeof fm.updated === "string" ? fm.updated : n.modified;
        const live = byEntity.get(KEY_OF(entity));
        return {
          id: n.id,
          title: n.title,
          entity,
          entityType,
          updated,
          mentionCount: live?.mentionCount,
        };
      })
      .sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
  }

  /** Status counts for /api/status. Keyless — derives eligibility from the entity
   *  index and freshness from the cache. */
  status(): EncyclopediaStatus {
    let total = 0;
    let generated = 0;
    let stale = 0;
    try {
      for (const ref of eligibleEntities(this.entities)) {
        total++;
        const key = KEY_OF(ref.name);
        const sourceHash = sourceHashFor(this.store, this.entities, ref);
        if (this.isFresh(key, sourceHash)) generated++;
        else stale++;
      }
    } catch {
      /* no entities yet */
    }
    return {
      total,
      generated,
      stale,
      running: this.running,
      pausedForQuota: this.pausedForQuota,
      pausedUntil: this.guard.pausedUntilMs,
      lastError: this.lastError,
    };
  }
}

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

function coerceEntityType(t: unknown): EntityType {
  const s = String(t || "").toLowerCase().trim();
  return (ENTITY_TYPES as string[]).includes(s) ? (s as EntityType) : "other";
}
