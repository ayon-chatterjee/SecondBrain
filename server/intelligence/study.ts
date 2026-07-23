// V7 Intelligence — study.ts
//
// Flashcards (note/topic → [{q,a}]) and quizzes (→ [{q, choices[], answerIndex}])
// generated via the router's "flashcards" task, plus a lightweight spaced-
// repetition scheduler (SM-2-lite) persisted in data/study.json.
//
// SM-2-lite: each card carries an ease factor, an interval (days), a repetition
// count, and a due date. Grading a card (0..5, or the friendly again/hard/good/
// easy) updates those and schedules the next review. All scheduling math is pure
// and unit-tested; generation degrades keyless (throws NoKeyError upstream).

import fs from "node:fs";
import path from "node:path";
import type { Settings } from "../../shared/types.ts";
import type { VaultStore } from "../vault.ts";
import type { ProviderRouter } from "../router.ts";
import { DATA_DIR } from "../paths.ts";
import { NoKeyError } from "../providers.ts";
import { parseJsonReply } from "./shared.ts";

const STUDY_PATH = path.join(DATA_DIR, "study.json");

export interface Flashcard {
  id: string; // stable id: `${source}::${hash}`
  q: string;
  a: string;
  /** Note id this card came from, or "" for a topic. */
  source: string;
  sourceLabel: string; // note title or topic text
  createdAt: string; // ISO
  // SM-2-lite scheduling state:
  ease: number; // ease factor (>= 1.3), starts 2.5
  interval: number; // days until next review
  repetitions: number; // consecutive correct reviews
  due: string; // ISO date this card is next due
  lastReviewed: string | null;
}

export interface QuizQuestion {
  q: string;
  choices: string[];
  answerIndex: number;
}

interface StudyFile {
  version: 1;
  cards: Record<string, Flashcard>;
}

// ---- Persistence -----------------------------------------------------------

function load(): StudyFile {
  try {
    const raw = fs.readFileSync(STUDY_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.cards) return parsed as StudyFile;
  } catch {
    /* missing/corrupt → fresh */
  }
  return { version: 1, cards: {} };
}

function save(data: StudyFile): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STUDY_PATH, JSON.stringify(data, null, 2), "utf8");
}

// ---- SM-2-lite math (pure, testable) ---------------------------------------

/** Map the friendly grades to SM-2 quality 0..5. */
export type Grade = "again" | "hard" | "good" | "easy" | 0 | 1 | 2 | 3 | 4 | 5;

export function gradeToQuality(g: Grade): number {
  if (typeof g === "number") return Math.max(0, Math.min(5, Math.round(g)));
  switch (g) {
    case "again":
      return 1;
    case "hard":
      return 3;
    case "good":
      return 4;
    case "easy":
      return 5;
  }
}

const MS_DAY = 86_400_000;

export interface Sm2State {
  ease: number;
  interval: number;
  repetitions: number;
}

/**
 * SM-2-lite update. Given the current state and a quality 0..5, return the next
 * ease/interval/repetitions. Quality < 3 resets the streak (relearn tomorrow);
 * otherwise interval grows: 1 → 6 → interval*ease. Ease floored at 1.3.
 * Deterministic and side-effect free for unit tests.
 */
export function sm2(state: Sm2State, quality: number): Sm2State {
  const q = Math.max(0, Math.min(5, quality));
  let { ease, interval, repetitions } = state;

  if (q < 3) {
    // Lapse — relearn tomorrow, keep ease slightly penalized.
    repetitions = 0;
    interval = 1;
  } else {
    repetitions += 1;
    if (repetitions === 1) interval = 1;
    else if (repetitions === 2) interval = 6;
    else interval = Math.round(interval * ease);
  }
  // Ease update (classic SM-2 formula), floored at 1.3.
  ease = ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  if (ease < 1.3) ease = 1.3;

  return { ease, interval, repetitions };
}

/** Next due ISO date from an interval in days. */
export function nextDue(intervalDays: number, from = Date.now()): string {
  return new Date(from + intervalDays * MS_DAY).toISOString();
}

// ---- Card ids + dedupe -----------------------------------------------------

/** Stable-ish hash of a question so re-generating a note doesn't duplicate cards. */
function hashQ(source: string, q: string): string {
  const norm = (source + "|" + q).toLowerCase().replace(/\s+/g, " ").trim();
  let h = 5381;
  for (let i = 0; i < norm.length; i++) h = ((h << 5) + h + norm.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function newCard(source: string, sourceLabel: string, q: string, a: string): Flashcard {
  const now = new Date();
  return {
    id: `${source || "topic"}::${hashQ(source || sourceLabel, q)}`,
    q,
    a,
    source,
    sourceLabel,
    createdAt: now.toISOString(),
    ease: 2.5,
    interval: 0,
    repetitions: 0,
    due: now.toISOString(), // new cards are due immediately
    lastReviewed: null,
  };
}

// ---- Generation ------------------------------------------------------------

export interface StudyDeps {
  store: VaultStore;
  router: ProviderRouter;
}

const FLASHCARD_SYSTEM =
  "You write study flashcards from a person's note. Reply ONLY with JSON: " +
  '{"cards":[{"q":"question","a":"concise answer"}]}. Make 5-10 clear, self-contained cards ' +
  "that test understanding of the key ideas. Questions must be answerable from the note. No markdown in fields.";

const QUIZ_SYSTEM =
  "You write a multiple-choice quiz from a person's note. Reply ONLY with JSON: " +
  '{"questions":[{"q":"question","choices":["a","b","c","d"],"answerIndex":0}]}. ' +
  "Make 5-8 questions, each with exactly 4 plausible choices and one correct answerIndex (0-based). " +
  "Ground every question in the note.";

/** Resolve the source text + label for a note id or a free topic. */
function resolveSource(
  deps: StudyDeps,
  args: { noteId?: string; topic?: string }
): { source: string; label: string; text: string } {
  if (args.noteId) {
    const full = deps.store.get(args.noteId);
    if (!full) throw new Error("Note not found.");
    return { source: args.noteId, label: full.title, text: full.body || "" };
  }
  const topic = (args.topic || "").trim();
  if (!topic) throw new Error("Provide a noteId or a topic.");
  // For a topic, gather a few relevant notes lexically as grounding.
  const hits = deps.store.lexicalSearch(topic, 4);
  const text = hits
    .map((h) => {
      const f = deps.store.get(h.id);
      return f ? `# ${f.title}\n${(f.body || "").slice(0, 1500)}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
  return { source: "", label: topic, text: text || topic };
}

export interface GenerateResult {
  added: number;
  duplicates: number;
  cards: Flashcard[]; // the cards for this source (new + existing), due-sorted
  via?: string;
}

/**
 * Generate flashcards for a note or topic and MERGE into the store, deduping
 * against existing cards for the same source. Throws NoKeyError if AI is off.
 */
export async function generateFlashcards(
  cfg: Settings,
  deps: StudyDeps,
  args: { noteId?: string; topic?: string }
): Promise<GenerateResult> {
  const { source, label, text } = resolveSource(deps, args);
  if (!text.trim()) throw new Error("Nothing to make cards from.");

  const { result, providerId } = await deps.router.runTask(cfg, "flashcards", (p) =>
    p.complete(
      [
        { role: "system", content: FLASHCARD_SYSTEM },
        { role: "user", content: `Note: ${label}\n\n${text.slice(0, 8000)}` },
      ],
      { timeoutMs: 60_000 }
    )
  );
  const parsed = parseJsonReply<{ cards?: { q?: string; a?: string }[] }>(result);
  const proposed = Array.isArray(parsed.cards) ? parsed.cards : [];

  const data = load();
  let added = 0;
  let duplicates = 0;
  for (const c of proposed) {
    const q = String(c.q || "").trim();
    const a = String(c.a || "").trim();
    if (!q || !a) continue;
    const card = newCard(source, label, q, a);
    if (data.cards[card.id]) {
      duplicates++;
      continue;
    }
    data.cards[card.id] = card;
    added++;
  }
  save(data);

  const forSource = Object.values(data.cards)
    .filter((c) => (source ? c.source === source : c.sourceLabel === label))
    .sort((a, b) => a.due.localeCompare(b.due));
  return { added, duplicates, cards: forSource, via: providerId };
}

/** Generate a quiz (NOT persisted — quizzes are ephemeral). Throws NoKeyError. */
export async function generateQuiz(
  cfg: Settings,
  deps: StudyDeps,
  args: { noteId?: string; topic?: string }
): Promise<{ questions: QuizQuestion[]; via?: string }> {
  const { label, text } = resolveSource(deps, args);
  if (!text.trim()) throw new Error("Nothing to make a quiz from.");
  const { result, providerId } = await deps.router.runTask(cfg, "flashcards", (p) =>
    p.complete(
      [
        { role: "system", content: QUIZ_SYSTEM },
        { role: "user", content: `Note: ${label}\n\n${text.slice(0, 8000)}` },
      ],
      { timeoutMs: 60_000 }
    )
  );
  const parsed = parseJsonReply<{ questions?: any[] }>(result);
  const questions: QuizQuestion[] = (Array.isArray(parsed.questions) ? parsed.questions : [])
    .map((q: any) => ({
      q: String(q?.q || "").trim(),
      choices: Array.isArray(q?.choices) ? q.choices.map((c: any) => String(c)) : [],
      answerIndex: Number.isInteger(q?.answerIndex) ? q.answerIndex : 0,
    }))
    .filter((q) => q.q && q.choices.length >= 2 && q.answerIndex < q.choices.length);
  return { questions, via: providerId };
}

// ---- Review scheduling (keyless) -------------------------------------------

/** Cards due for review now (due <= now), most-overdue first. Keyless. */
export function dueCards(now = Date.now(), limit = 50): Flashcard[] {
  const data = load();
  return Object.values(data.cards)
    .filter((c) => Date.parse(c.due) <= now)
    .sort((a, b) => a.due.localeCompare(b.due))
    .slice(0, limit);
}

/** All cards, for stats / study-all. Keyless. */
export function allCards(): Flashcard[] {
  return Object.values(load().cards).sort((a, b) => a.due.localeCompare(b.due));
}

/** Cards for a specific source note. Keyless. */
export function cardsForNote(noteId: string): Flashcard[] {
  return Object.values(load().cards)
    .filter((c) => c.source === noteId)
    .sort((a, b) => a.due.localeCompare(b.due));
}

export interface GradeResult {
  card: Flashcard;
}

/**
 * Grade a card, updating its SM-2-lite state and due date, and persist. Keyless.
 * Throws if the card id is unknown.
 */
export function gradeCard(id: string, grade: Grade, now = Date.now()): GradeResult {
  const data = load();
  const card = data.cards[id];
  if (!card) throw new Error("Card not found.");
  const quality = gradeToQuality(grade);
  const next = sm2({ ease: card.ease, interval: card.interval, repetitions: card.repetitions }, quality);
  card.ease = next.ease;
  card.interval = next.interval;
  card.repetitions = next.repetitions;
  card.due = nextDue(next.interval, now);
  card.lastReviewed = new Date(now).toISOString();
  save(data);
  return { card };
}

/** Summary stats for /api/status + Insights. Keyless. */
export function studyStats(now = Date.now()): { total: number; due: number } {
  const cards = Object.values(load().cards);
  return { total: cards.length, due: cards.filter((c) => Date.parse(c.due) <= now).length };
}

// Exposed for tests that need a clean slate without touching disk conventions.
export const __testing = { STUDY_PATH, load, save, newCard };
export { NoKeyError };
