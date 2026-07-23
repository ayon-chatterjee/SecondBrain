// V7 Intelligence — memories.ts
//
// Two fully KEYLESS features (no AI, no network):
//   • On This Day — notes created/modified on today's month-day in a prior
//     week / month / year. Pure calendar math over VaultStore metadata.
//   • Resurfacing — the "forgotten ideas" nudge: semantically-central notes
//     (graph PageRank / centrality) that you HAVEN'T touched recently. Uses the
//     same PageRank the Explore ranking uses (keyless); embeddings, when present,
//     only diversify the picks so they aren't all near-duplicates.
//
// Both are cheap and deterministic, so the Insights page and the daily-note
// header can call them on every load with no key configured.

import type { NoteMeta } from "../../shared/types.ts";
import type { VaultStore } from "../vault.ts";
import type { EmbeddingEngine } from "../embeddings.ts";
import { pageRank } from "../rank.ts";

export interface MemoryNote {
  id: string;
  title: string;
  folder: string;
  /** The date we matched on (created or modified), ISO. */
  date: string;
  /** Whole days ago, for "1 year ago" style phrasing. */
  daysAgo: number;
  /** Human phrase: "1 year ago", "2 months ago", "3 weeks ago". */
  ago: string;
  /** Which field matched — created is the stronger "on this day" signal. */
  matched: "created" | "modified";
}

export interface OnThisDayGroup {
  /** "years" | "months" | "weeks" — the coarsest bucket the note falls in. */
  bucket: "years" | "months" | "weeks";
  label: string; // "A year ago", "Earlier months", "Recent weeks"
  notes: MemoryNote[];
}

export interface OnThisDayResult {
  today: string; // YYYY-MM-DD
  groups: OnThisDayGroup[];
  count: number;
}

const MS_DAY = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function agoPhrase(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const years = Math.round(days / 365);
  if (days >= 330) return years === 1 ? "1 year ago" : `${years} years ago`;
  const months = Math.round(days / 30);
  if (days >= 26) return months === 1 ? "1 month ago" : `${months} months ago`;
  const weeks = Math.round(days / 7);
  return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
}

/** Does `iso` land on the same month+day as `today`, but in the past? */
function sameMonthDayPast(iso: string | undefined, today: Date): { days: number } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getMonth() !== today.getMonth() || d.getDate() !== today.getDate()) return null;
  // Compare by calendar day so "earlier today" isn't counted as a memory.
  const a = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const b = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((a.getTime() - b.getTime()) / MS_DAY);
  if (days <= 0) return null; // today or the future → not a memory
  return { days };
}

/**
 * On This Day — pure date math, no AI. Notes whose created (preferred) or
 * modified month-day equals today's, from a prior week/month/year, grouped
 * coarsest-bucket-first. Exported window-injectable `now` for deterministic
 * tests.
 */
export function onThisDay(store: VaultStore, now = new Date()): OnThisDayResult {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const seen = new Set<string>();
  const hits: MemoryNote[] = [];

  for (const n of store.list()) {
    // Prefer created (a truer "on this day"); fall back to modified.
    let matched: "created" | "modified" | null = null;
    let m = sameMonthDayPast(n.created, today);
    if (m) matched = "created";
    else {
      m = sameMonthDayPast(n.modified, today);
      if (m) matched = "modified";
    }
    if (!m || !matched) continue;
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    const date = matched === "created" ? n.created! : n.modified!;
    hits.push({
      id: n.id,
      title: n.title,
      folder: n.folder,
      date,
      daysAgo: m.days,
      ago: agoPhrase(m.days),
      matched,
    });
  }

  hits.sort((a, b) => b.daysAgo - a.daysAgo); // oldest memory first

  const years: MemoryNote[] = [];
  const months: MemoryNote[] = [];
  const weeks: MemoryNote[] = [];
  for (const h of hits) {
    if (h.daysAgo >= 330) years.push(h);
    else if (h.daysAgo >= 26) months.push(h);
    else weeks.push(h);
  }

  const groups: OnThisDayGroup[] = [];
  if (years.length) groups.push({ bucket: "years", label: "Years ago today", notes: years });
  if (months.length) groups.push({ bucket: "months", label: "Months ago today", notes: months });
  if (weeks.length) groups.push({ bucket: "weeks", label: "Weeks ago today", notes: weeks });

  return {
    today: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`,
    groups,
    count: hits.length,
  };
}

export interface ForgottenNote {
  id: string;
  title: string;
  folder: string;
  modified?: string;
  daysSinceTouched: number;
  centrality: number; // 0..1 PageRank / degree centrality
  why: string;
}

export interface ResurfaceResult {
  notes: ForgottenNote[];
  usedEmbeddings: boolean; // whether embeddings diversified the picks
}

export interface ResurfaceOpts {
  /** Only consider notes untouched for at least this many days. Default 21. */
  minDays?: number;
  /** How many to return. Default 5. */
  limit?: number;
  now?: number;
}

/**
 * Resurfacing — pick N semantically-central notes NOT modified recently. Fully
 * keyless: centrality comes from PageRank over the note graph (the same signal
 * Explore uses). When embeddings exist, we greedily de-duplicate so the picks
 * aren't near-copies of each other; without them we just take the most central.
 */
export function resurface(
  store: VaultStore,
  embeddings: EmbeddingEngine | null,
  opts: ResurfaceOpts = {}
): ResurfaceResult {
  const minDays = opts.minDays ?? 21;
  const limit = opts.limit ?? 5;
  const now = opts.now ?? Date.now();

  const graph = store.buildGraph();
  const ranks = pageRank(store.allNoteIds(), graph.edges);

  // Candidates: notes not touched in `minDays`.
  const candidates: ForgottenNote[] = [];
  for (const n of store.list()) {
    const t = n.modified ? Date.parse(n.modified) : NaN;
    const days = Number.isNaN(t) ? Infinity : Math.floor((now - t) / MS_DAY);
    if (days < minDays) continue;
    const centrality = ranks.get(n.id) ?? 0;
    candidates.push({
      id: n.id,
      title: n.title,
      folder: n.folder,
      modified: n.modified,
      daysSinceTouched: Number.isFinite(days) ? days : 0,
      centrality,
      why: buildWhy(centrality, Number.isFinite(days) ? days : 0),
    });
  }
  // Most central (and, ties broken by, longest-untouched) first.
  candidates.sort((a, b) => b.centrality - a.centrality || b.daysSinceTouched - a.daysSinceTouched);

  // Diversify with embeddings when available: skip a candidate too similar to
  // one already picked, so we surface a spread of ideas, not a cluster.
  let usedEmbeddings = false;
  if (embeddings && embeddings.hasEmbeddings) {
    usedEmbeddings = true;
    const picked: ForgottenNote[] = [];
    const SIM = 0.82; // near-duplicate threshold
    for (const c of candidates) {
      if (picked.length >= limit) break;
      const tooSimilar = picked.some((p) => {
        const s = embeddings.similarityBetween(p.id, c.id);
        return s !== null && s >= SIM;
      });
      if (!tooSimilar) picked.push(c);
    }
    // If diversity filtering left us short, backfill from the ranked list.
    if (picked.length < limit) {
      for (const c of candidates) {
        if (picked.length >= limit) break;
        if (!picked.some((p) => p.id === c.id)) picked.push(c);
      }
    }
    return { notes: picked.slice(0, limit), usedEmbeddings };
  }

  return { notes: candidates.slice(0, limit), usedEmbeddings };
}

function buildWhy(centrality: number, days: number): string {
  const parts: string[] = [];
  if (centrality >= 0.6) parts.push("a well-connected idea");
  else if (centrality > 0) parts.push("linked into your notes");
  else parts.push("worth another look");
  if (days >= 330) parts.push("untouched for over a year");
  else if (days >= 60) parts.push(`untouched for ${Math.round(days / 30)} months`);
  else parts.push(`untouched for ${Math.round(days / 7)} weeks`);
  const s = parts.join(" · ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** For rendering: flatten On-This-Day into a plain list (used by the daily-note
 *  header nudge). */
export function memoriesFlat(r: OnThisDayResult): MemoryNote[] {
  return r.groups.flatMap((g) => g.notes);
}

export type { NoteMeta };
