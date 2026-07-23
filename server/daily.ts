import fs from "node:fs";
import path from "node:path";
import type { VaultStore } from "./vault.ts";
import { fillTemplate } from "./templates.ts";

/** Folder (inside the vault) where daily notes live: vault/Daily/YYYY-MM-DD.md */
export const DAILY_DIR = "Daily";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a well-formed YYYY-MM-DD string. */
export function isDateString(s: string): boolean {
  return DATE_RE.test(s);
}

/** Today in local time as YYYY-MM-DD (matches how a person reads their calendar). */
export function todayString(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The note id for a given date's daily note. */
export function dailyId(date: string): string {
  return `${DAILY_DIR}/${date}.md`;
}

/** Shift a YYYY-MM-DD by whole days (local-time safe). */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return todayString(dt);
}

/** A friendly long-form date, e.g. "Sunday, 13 July 2026". */
export function prettyDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Default Daily-note body when no Templates/Daily.md exists yet. */
function fallbackDailyTemplate(): string {
  return [
    "---",
    "title: {{date}}",
    "tags: [daily]",
    "created: {{date}}",
    "---",
    "",
    "# {{date}}",
    "",
    "← [[yesterday]] · [[tomorrow]] →",
    "",
    "## On my mind",
    "",
    "- ",
    "",
    "## Notes",
    "",
    "",
  ].join("\n");
}

/** Read the Daily template body (Templates/Daily.md), or a built-in fallback. */
function dailyTemplateSource(store: VaultStore): string {
  const tpl = store.getBody("Templates/Daily.md");
  if (tpl && tpl.trim()) {
    // getBody returns the body without frontmatter — reattach a title fm so the
    // created note has a sensible title even if the template body omits one.
    const raw = store.get("Templates/Daily.md")?.raw;
    if (raw) return raw;
  }
  return fallbackDailyTemplate();
}

/**
 * Open (or create) the daily note for a date. Creating today's note twice
 * returns the SAME file — creation is idempotent, keyed by the date filename.
 * Also ensures [[yesterday]] / [[tomorrow]] auto-link to the neighbouring days.
 */
export function openOrCreateDaily(
  store: VaultStore,
  date: string
): { id: string; created: boolean } {
  const id = dailyId(date);
  if (store.has(id)) return { id, created: false };

  const yesterday = shiftDate(date, -1);
  const tomorrow = shiftDate(date, 1);

  let content = fillTemplate(dailyTemplateSource(store), {
    date,
    title: date,
    time: new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  });

  // Auto-link yesterday/tomorrow by date. The literal [[yesterday]]/[[tomorrow]]
  // are rewritten to the dated daily-note titles so they resolve to real notes.
  content = content
    .replace(/\[\[yesterday\]\]/gi, `[[${yesterday}]]`)
    .replace(/\[\[tomorrow\]\]/gi, `[[${tomorrow}]]`);

  // If the template didn't include navigation links, append a small footer so the
  // day is always reachable from its neighbours.
  if (!/\[\[\d{4}-\d{2}-\d{2}\]\]/.test(content)) {
    content = content.replace(/\n*$/, "") + `\n\n---\n← [[${yesterday}]] · [[${tomorrow}]] →\n`;
  }

  store.write(id, content);
  return { id, created: true };
}

/** All dates (YYYY-MM-DD) that already have a daily note — for calendar dots. */
export function existingDailyDates(vaultDir: string): string[] {
  const dir = path.join(vaultDir, DAILY_DIR);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .map((f) => f.replace(/\.md$/, ""))
    .sort();
}
