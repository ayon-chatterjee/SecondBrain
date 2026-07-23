// Shared helpers for the V7 Intelligence module.
//
// A single place for the small, pure utilities the intelligence features share:
// robust JSON extraction from an LLM reply (models sometimes wrap JSON in
// ```fences``` or add a stray sentence), and date-window math for reports and
// On-This-Day. Kept dependency-free so unit tests exercise them without a
// running server or any API key.

/**
 * Pull a JSON value out of a raw model reply. Strips ```json fences, then falls
 * back to slicing from the first `{`/`[` to its matching close so a stray
 * preamble ("Here's the JSON:") doesn't break parsing. Throws if nothing
 * parses — callers turn that into a friendly "AI had trouble" message.
 */
export function parseJsonReply<T = unknown>(raw: string): T {
  const cleaned = String(raw ?? "")
    .replace(/^﻿/, "")
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  // Fast path: the whole thing is JSON.
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    /* fall through to slice */
  }
  // Slice from the first opening bracket to the last matching close.
  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  const starts = [firstObj, firstArr].filter((i) => i >= 0);
  if (starts.length) {
    const start = Math.min(...starts);
    const open = cleaned[start];
    const close = open === "{" ? "}" : "]";
    const end = cleaned.lastIndexOf(close);
    if (end > start) {
      const slice = cleaned.slice(start, end + 1);
      try {
        return JSON.parse(slice) as T;
      } catch {
        /* fall through to throw */
      }
    }
  }
  throw new Error("Could not parse a JSON reply from the AI.");
}

export type ReportPeriod = "week" | "month";

export interface DateWindow {
  start: Date; // inclusive
  end: Date; // exclusive
  label: string; // e.g. "Week of Jul 7–13, 2026" or "July 2026"
  /** Stable slug used in the report note's filename, e.g. "2026-W28" / "2026-07". */
  slug: string;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MON_SHORT = MONTHS.map((m) => m.slice(0, 3));

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** ISO week number (1..53) for a date — used to slug weekly reports. */
export function isoWeek(d: Date): { year: number; week: number } {
  // Copy so we don't mutate the caller's date; work in UTC-ish local terms.
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  // Thursday of this week decides the ISO year.
  const day = (date.getDay() + 6) % 7; // Mon=0..Sun=6
  date.setDate(date.getDate() - day + 3);
  const firstThursday = new Date(date.getFullYear(), 0, 4);
  const firstDay = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDay + 3);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return { year: date.getFullYear(), week };
}

/**
 * The window a report covers, ending at `now`. Weekly = the 7 days up to and
 * including today; monthly = the current calendar month up to today. (For the
 * scheduler's "just-ended" runs, pass a `now` inside the period you want.)
 */
export function reportWindow(period: ReportPeriod, now = new Date()): DateWindow {
  if (period === "week") {
    // Monday-start week containing `now`.
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1); // exclusive: tomorrow 00:00
    const dow = (now.getDay() + 6) % 7; // Mon=0
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
    const last = new Date(end.getTime() - 86_400_000);
    const sameMonth = start.getMonth() === last.getMonth();
    const label = sameMonth
      ? `Week of ${MON_SHORT[start.getMonth()]} ${start.getDate()}–${last.getDate()}, ${last.getFullYear()}`
      : `Week of ${MON_SHORT[start.getMonth()]} ${start.getDate()} – ${MON_SHORT[last.getMonth()]} ${last.getDate()}, ${last.getFullYear()}`;
    const { year, week } = isoWeek(now);
    return { start, end, label, slug: `${year}-W${pad2(week)}` };
  }
  // month
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const label = `${MONTHS[now.getMonth()]} ${now.getFullYear()}`;
  const slug = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  return { start, end, label, slug };
}

/** True if `iso` (a note's created/modified) falls inside [start, end). */
export function inWindow(iso: string | undefined, w: DateWindow): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return false;
  return t >= w.start.getTime() && t < w.end.getTime();
}

/** Local YYYY-MM-DD for a date (no timezone surprises). */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
