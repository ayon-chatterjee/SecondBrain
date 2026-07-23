// Suggested internal links for a freshly captured note. After structuring we:
//   1. embed the note text (router "embed" chain) → semantic top-K existing notes
//   2. add entity overlaps (shared named entities with existing notes)
//   3. build a plain-English "why" for each proposal
// These are PROPOSALS only — the UI approves them before any [[wikilink]] is
// written. Degrades to entity-overlap-only when embeddings aren't available.

import type { Settings } from "../../shared/types.ts";
import type { EmbeddingEngine } from "../embeddings.ts";
import type { EntityEngine } from "../entities.ts";
import type { KnowledgeObject, SuggestedLink } from "./types.ts";

const KEY = (s: string) => s.trim().toLowerCase();

/**
 * Propose existing notes to link to. `excludeId` skips the note itself (once it
 * has been written + indexed). Combines semantic neighbours and entity overlaps,
 * ranks by a blended signal, and returns at most `limit` proposals with reasons.
 */
export async function suggestLinks(
  cfg: Settings,
  engine: EmbeddingEngine,
  entities: EntityEngine,
  ko: KnowledgeObject,
  opts: { excludeId?: string; excludeTitle?: string; limit?: number } = {}
): Promise<SuggestedLink[]> {
  const limit = opts.limit ?? 6;
  const excludeId = opts.excludeId;
  const excludeTitle = opts.excludeTitle ? KEY(opts.excludeTitle) : "";

  // Per-candidate accumulator: id → { title, semantic, sharedEntities[] }.
  type Cand = { id: string; title: string; semantic: number; shared: string[] };
  const byId = new Map<string, Cand>();

  // ---- Semantic neighbours (best-effort; needs an embedding provider + index) ----
  if (engine.hasEmbeddings) {
    try {
      const queryText = [
        ko.title,
        ko.summary,
        ko.keyIdeas.join(". "),
        ko.entities.join(", "),
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 6000);
      const qv = await engine.embedQuery(cfg, queryText);
      for (const hit of engine.semanticSearch(qv, limit + 4, 0.55)) {
        if (hit.id === excludeId) continue;
        if (KEY(hit.title) === excludeTitle) continue;
        byId.set(hit.id, { id: hit.id, title: hit.title, semantic: hit.score, shared: [] });
      }
    } catch {
      /* keyless / quota — fall through to entity overlaps */
    }
  }

  // ---- Entity overlaps (works without embeddings) ----
  const koEntityKeys = new Set(ko.entities.map(KEY));
  if (koEntityKeys.size) {
    for (const name of ko.entities) {
      for (const note of entities.notesForEntity(name)) {
        if (note.id === excludeId) continue;
        if (KEY(note.title) === excludeTitle) continue;
        const c = byId.get(note.id) || { id: note.id, title: note.title, semantic: 0, shared: [] };
        if (!c.shared.some((s) => KEY(s) === KEY(name))) c.shared.push(name);
        byId.set(note.id, c);
      }
    }
  }

  // ---- Rank: semantic score + a bump per shared entity ----
  const ranked = [...byId.values()]
    .map((c) => ({ ...c, blended: c.semantic + Math.min(c.shared.length, 3) * 0.12 }))
    .filter((c) => c.blended > 0)
    .sort((a, b) => b.blended - a.blended)
    .slice(0, limit);

  return ranked.map((c) => ({ noteId: c.id, title: c.title, why: whyFor(c.semantic, c.shared) }));
}

/** Plain-English reason a note was proposed (mirrors rank.ts "why" voice). */
function whyFor(semantic: number, shared: string[]): string {
  const parts: string[] = [];
  if (semantic >= 0.55) parts.push(`Close meaning match (${Math.round(semantic * 100)}%)`);
  if (shared.length) {
    const shown = shared.slice(0, 2).map((e) => `“${e}”`).join(" and ");
    parts.push(`${semantic >= 0.55 ? "also mentions" : "Mentions"} ${shown}`);
  }
  if (!parts.length) parts.push("Related to this capture");
  const joined = parts.join(" · ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
