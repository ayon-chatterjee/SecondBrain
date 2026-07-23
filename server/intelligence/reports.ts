// V7 Intelligence — reports.ts
//
// Weekly + monthly "intelligence report". Gathers the notes created/modified in
// the window (from VaultStore metadata), sends a COMPACT digest to the router's
// "report" task, and renders the structured result to a Markdown note in
// `Goals & Reviews/Reports/`. Cheap: only titles + short excerpts go to the
// model, and a period that already has a report is skipped by the scheduler.
//
// Fully degrades keyless — with no AI key `generateReport` throws NoKeyError,
// which the route turns into a friendly "add a key" message; the lister and the
// "does a report exist?" check work with no key at all.

import type { Settings, NoteMeta } from "../../shared/types.ts";
import type { VaultStore } from "../vault.ts";
import type { ProviderRouter } from "../router.ts";
import { NoKeyError } from "../providers.ts";
import { parseJsonReply, reportWindow, inWindow, type ReportPeriod, type DateWindow } from "./shared.ts";

export const REPORTS_DIR = "Goals & Reviews/Reports";

export interface ReportContent {
  themes: string[];
  workedOn: string[];
  decisions: string[];
  achievements: string[];
  learned: string[];
  openQuestions: string[];
  keyNoteLinks: { id: string; title: string }[];
}

export interface GeneratedReport {
  id: string; // note id (relative path)
  period: ReportPeriod;
  slug: string;
  label: string;
  noteCount: number;
  content: ReportContent;
  via?: string; // provider that answered
}

export interface ReportListItem {
  id: string;
  title: string;
  period: ReportPeriod | "unknown";
  slug: string;
  created?: string;
  modified?: string;
}

const EMPTY_CONTENT: ReportContent = {
  themes: [],
  workedOn: [],
  decisions: [],
  achievements: [],
  learned: [],
  openQuestions: [],
  keyNoteLinks: [],
};

/** Notes touched (created OR modified) inside the window, newest first. */
export function notesInWindow(store: VaultStore, w: DateWindow): NoteMeta[] {
  return store
    .list()
    .filter((n) => inWindow(n.created, w) || inWindow(n.modified, w))
    // Reports live in Goals & Reviews/Reports — never fold prior reports into a
    // new one (avoids self-reference loops).
    .filter((n) => !n.id.startsWith(REPORTS_DIR + "/"))
    .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
}

/** Build the compact digest sent to the model — titles + a short excerpt each,
 *  capped so the whole prompt stays well within a free-tier context. */
function buildDigest(store: VaultStore, notes: NoteMeta[]): string {
  const MAX_NOTES = 60;
  const EXCERPT = 320;
  const lines: string[] = [];
  for (const n of notes.slice(0, MAX_NOTES)) {
    const full = store.get(n.id);
    const body = (full?.body || "").replace(/\s+/g, " ").trim().slice(0, EXCERPT);
    const tags = n.tags.length ? ` [tags: ${n.tags.slice(0, 5).join(", ")}]` : "";
    lines.push(`- (${n.id}) "${n.title}"${tags}: ${body}`);
  }
  return lines.join("\n");
}

const SYSTEM_PROMPT =
  "You are a thoughtful research assistant writing a personal review of someone's notes " +
  "from a period of time. Read the note digest and reply ONLY with JSON of this exact shape: " +
  '{"themes":[".."],"workedOn":[".."],"decisions":[".."],"achievements":[".."],"learned":[".."],' +
  '"openQuestions":[".."],"keyNoteLinks":["<note-id>", ..]}. ' +
  "Each array holds short, plain-English strings (no markdown). keyNoteLinks holds up to 6 of the " +
  "most important note ids EXACTLY as given in parentheses. Be concrete and specific to the notes; " +
  "if a section has nothing, use an empty array. Do not invent facts.";

/**
 * Generate a report for the given period and SAVE it as a note. Throws
 * NoKeyError when AI is unavailable (caller degrades). Returns the saved note's
 * id + the structured content.
 */
export async function generateReport(
  period: ReportPeriod,
  cfg: Settings,
  deps: { store: VaultStore; router: ProviderRouter },
  now = new Date()
): Promise<GeneratedReport> {
  const { store, router } = deps;
  const w = reportWindow(period, now);
  const notes = notesInWindow(store, w);

  const digest = buildDigest(store, notes);
  let content: ReportContent = { ...EMPTY_CONTENT };
  let via: string | undefined;

  if (notes.length === 0) {
    // Nothing happened this period — still produce a (tiny) valid report note
    // rather than erroring, so the scheduler doesn't retry forever. No AI call.
    content = { ...EMPTY_CONTENT, themes: ["A quiet period — no notes were created or updated."] };
  } else {
    const { result, providerId } = await router.runTask(cfg, "report", (p) =>
      p.complete(
        [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `Period: ${w.label}\nNotes touched this period (${notes.length}):\n\n${digest}`,
          },
        ],
        { timeoutMs: 90_000 }
      )
    );
    via = providerId;
    content = normalizeContent(parseJsonReply(result), notes);
  }

  const md = renderReportMarkdown(period, w, notes.length, content, store);
  const title = period === "week" ? `Weekly Report — ${w.label}` : `Monthly Report — ${w.label}`;
  // Deterministic filename per period so re-runs overwrite rather than pile up.
  const id = `${REPORTS_DIR}/${w.slug} ${period === "week" ? "Weekly" : "Monthly"}.md`;
  store.write(id, md);

  return { id, period, slug: w.slug, label: w.label, noteCount: notes.length, content, via };
}

/** Coerce a parsed model reply into a valid ReportContent; resolve keyNoteLinks
 *  to real notes (dropping ids the model hallucinated). */
function normalizeContent(parsed: any, notes: NoteMeta[]): ReportContent {
  const arr = (v: any): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : [];
  const known = new Map(notes.map((n) => [n.id, n.title] as const));
  const links: { id: string; title: string }[] = [];
  if (Array.isArray(parsed?.keyNoteLinks)) {
    for (const raw of parsed.keyNoteLinks) {
      const id = String(raw).trim();
      if (known.has(id) && !links.some((l) => l.id === id)) {
        links.push({ id, title: known.get(id)! });
      }
      if (links.length >= 6) break;
    }
  }
  return {
    themes: arr(parsed?.themes),
    workedOn: arr(parsed?.workedOn),
    decisions: arr(parsed?.decisions),
    achievements: arr(parsed?.achievements),
    learned: arr(parsed?.learned),
    openQuestions: arr(parsed?.openQuestions),
    keyNoteLinks: links,
  };
}

/** Render the Markdown note. Uses [[wikilinks]] by title so links resolve in
 *  the editor/graph. Frontmatter marks it as a report for the lister + scheduler. */
export function renderReportMarkdown(
  period: ReportPeriod,
  w: DateWindow,
  noteCount: number,
  c: ReportContent,
  store: VaultStore
): string {
  const nowIso = new Date().toISOString();
  const created = nowIso.slice(0, 10);
  const section = (heading: string, items: string[]): string => {
    if (!items.length) return `## ${heading}\n\n_Nothing noted._\n`;
    return `## ${heading}\n\n${items.map((i) => `- ${i}`).join("\n")}\n`;
  };
  const links = c.keyNoteLinks.length
    ? c.keyNoteLinks
        .map((l) => {
          const meta = store.getMeta(l.id);
          const title = meta?.title || l.title;
          return `- [[${title}]]`;
        })
        .join("\n")
    : "_None highlighted._";

  const fm =
    `---\n` +
    `type: report\n` +
    `report_period: ${period}\n` +
    `report_slug: ${w.slug}\n` +
    `created: ${created}\n` +
    `tags: [report, review]\n` +
    `---\n\n`;

  const title = period === "week" ? `Weekly Report — ${w.label}` : `Monthly Report — ${w.label}`;

  return (
    fm +
    `# ${title}\n\n` +
    `_Generated ${created} · ${noteCount} note${noteCount === 1 ? "" : "s"} in this period._\n\n` +
    section("Themes", c.themes) +
    "\n" +
    section("What you worked on", c.workedOn) +
    "\n" +
    section("Decisions", c.decisions) +
    "\n" +
    section("Achievements", c.achievements) +
    "\n" +
    section("What you learned", c.learned) +
    "\n" +
    section("Open questions", c.openQuestions) +
    "\n" +
    `## Key notes\n\n${links}\n`
  );
}

/** List saved reports, newest first. Keyless — reads note metadata only. */
export function listReports(store: VaultStore): ReportListItem[] {
  return store
    .list()
    .filter((n) => n.id.startsWith(REPORTS_DIR + "/"))
    .map((n) => {
      const full = store.get(n.id);
      const fm = (full?.frontmatter || {}) as Record<string, unknown>;
      const period =
        fm.report_period === "week" || fm.report_period === "month"
          ? (fm.report_period as ReportPeriod)
          : ("unknown" as const);
      const slug = typeof fm.report_slug === "string" ? fm.report_slug : "";
      return { id: n.id, title: n.title, period, slug, created: n.created, modified: n.modified };
    })
    .sort((a, b) => (b.created || "").localeCompare(a.created || ""));
}

/** True if a report for this period's slug already exists (scheduler guard). */
export function reportExists(store: VaultStore, period: ReportPeriod, now = new Date()): boolean {
  const w = reportWindow(period, now);
  return listReports(store).some((r) => r.slug === w.slug && (r.period === period || r.period === "unknown"));
}

/** Latest weekly + monthly report timestamps for /api/status. */
export function reportTimestamps(store: VaultStore): {
  week: string | null;
  month: string | null;
} {
  const reports = listReports(store);
  const latest = (p: ReportPeriod) =>
    reports.find((r) => r.period === p)?.created ?? null;
  return { week: latest("week"), month: latest("month") };
}
