// V7 Intelligence unit tests — stub providers + in-memory fixtures, no live API.
// Run with:  npx tsx server/intelligence.test.ts
//
// Covers:
//   • report/analyze/flashcards JSON parsing (incl. fenced + noisy replies)
//   • SM-2-lite scheduling math (grow / lapse / ease floor / due dates)
//   • On-This-Day date selection (month-day match, past-only, bucketing)
//   • resurface exclusion (recent notes excluded; centrality ordering)
//
// The store/embeddings are minimal fakes exposing only the methods the code
// under test calls, so nothing touches the real vault.

import assert from "node:assert";
import matter from "gray-matter";

import { parseJsonReply, reportWindow, inWindow, isoWeek } from "./intelligence/shared.ts";
import { onThisDay, resurface } from "./intelligence/memories.ts";
import { generateReport, reportExists, listReports } from "./intelligence/reports.ts";
import { analyze } from "./intelligence/analysis.ts";
import { sm2, gradeToQuality, nextDue } from "./intelligence/study.ts";
import { ProviderRouter } from "./router.ts";
import { UnsupportedTaskError, type Provider } from "./providers.ts";
import type { Settings, ProviderId, NoteMeta } from "../shared/types.ts";

let passed = 0;
function ok(name: string) {
  passed++;
  console.log(`  ✓ ${name}`);
}

// ---- fixtures --------------------------------------------------------------

function cfg(enabled: ProviderId[] = ["cerebras"]): Settings {
  const providers: any = {};
  for (const id of ["gemini", "openai", "groq", "cerebras", "openrouter"] as ProviderId[]) {
    providers[id] = {
      apiKey: enabled.includes(id) ? "k" : "",
      chatModel: "m",
      embeddingModel: id === "gemini" || id === "openai" ? "e" : undefined,
      enabled: enabled.includes(id),
    };
  }
  return {
    provider: "gemini",
    displayName: "",
    gemini: { apiKey: providers.gemini.apiKey, chatModel: "m", embeddingModel: "e" },
    openai: { apiKey: providers.openai.apiKey, chatModel: "m", embeddingModel: "e" },
    providers,
    routing: {},
    autoRoute: true,
    similarityThreshold: 0.75,
    vaultPath: "",
    notebooklm: { maxSources: 50, maxWordsPerSource: 500000 },
    includeTemplatesInResults: false,
    phoneAccess: false,
    captureToken: "",
  } as Settings;
}

function stubReply(reply: string): Provider {
  return {
    name: "cerebras",
    async embed() {
      throw new UnsupportedTaskError("no embed", "cerebras");
    },
    async complete() {
      return reply;
    },
    async *stream() {
      yield reply;
    },
    async ingestYouTube() {
      return { title: "", summary: "", keyPoints: [], transcriptMarkdown: "" };
    },
    async transcribe() {
      return { text: "" };
    },
  };
}

function routerReturning(reply: string): ProviderRouter {
  return new ProviderRouter(() => stubReply(reply));
}

// A minimal VaultStore-shaped fake. `notes` is a list of NoteMeta plus a body.
function fakeStore(notes: (Partial<NoteMeta> & { id: string; title: string; body?: string })[]) {
  const metas: NoteMeta[] = notes.map((n) => ({
    id: n.id,
    title: n.title,
    path: n.id,
    type: "note",
    tags: n.tags || [],
    folder: n.folder ?? (n.id.includes("/") ? n.id.slice(0, n.id.lastIndexOf("/")) : ""),
    source: undefined,
    created: n.created,
    modified: n.modified,
    outlinks: n.outlinks || [],
    wordCount: (n.body || "").split(/\s+/).length,
  }));
  const bodies = new Map(notes.map((n) => [n.id, n.body || ""]));
  const written: { id: string; content: string }[] = [];
  return {
    written,
    list: () => metas.slice(),
    allNoteIds: () => metas.map((m) => m.id),
    getMeta: (id: string) => metas.find((m) => m.id === id),
    get: (id: string) => {
      const m = metas.find((x) => x.id === id);
      if (!m) return undefined;
      const raw = bodies.get(id) || "";
      const parsed = matter(raw);
      return { ...m, body: parsed.content || raw, raw, frontmatter: parsed.data || {}, backlinks: [] };
    },
    lexicalSearch: (q: string, limit = 20) =>
      metas
        .filter((m) => (m.title + " " + (bodies.get(m.id) || "")).toLowerCase().includes(q.toLowerCase()))
        .slice(0, limit)
        .map((m) => ({ id: m.id, title: m.title, type: "note" as const, score: 1, snippet: "" })),
    buildGraph: () => ({
      nodes: metas.map((m) => ({ id: m.id, title: m.title, type: m.type, degree: 0, folder: m.folder, tags: m.tags })),
      edges: metas.flatMap((m) => m.outlinks.map((t) => ({ source: m.id, target: t, kind: "explicit" as const }))),
      aiEnabled: false,
    }),
    write: (id: string, content: string) => {
      written.push({ id, content });
      const m = metas.find((x) => x.id === id);
      if (m) return m;
      const nm: NoteMeta = {
        id, title: id, path: id, type: "note", tags: [], folder: "", outlinks: [], wordCount: 0,
      };
      metas.push(nm);
      bodies.set(id, content);
      return nm;
    },
  } as any;
}

const noEmbeddings = { hasEmbeddings: false, similarityBetween: () => null } as any;

// ---- tests -----------------------------------------------------------------

async function main() {
  console.log("intelligence tests\n");

  // 1) parseJsonReply — plain, fenced, and noisy-preamble variants.
  {
    assert.deepStrictEqual(parseJsonReply('{"a":1}'), { a: 1 });
    assert.deepStrictEqual(parseJsonReply('```json\n{"a":2}\n```'), { a: 2 });
    assert.deepStrictEqual(parseJsonReply('Here is the JSON: {"a":3} — enjoy!'), { a: 3 });
    assert.deepStrictEqual(parseJsonReply('```\n[1,2,3]\n```'), [1, 2, 3]);
    assert.throws(() => parseJsonReply("not json at all"));
    ok("parseJsonReply handles plain / fenced / noisy / array / garbage");
  }

  // 2) Report generation parses structured JSON + resolves keyNoteLinks.
  {
    const store = fakeStore([
      { id: "A.md", title: "Pricing model", body: "We chose usage-based pricing.", modified: "2026-07-16T10:00:00Z", created: "2026-07-16T10:00:00Z" },
      { id: "B.md", title: "Onboarding", body: "New flow shipped.", modified: "2026-07-15T10:00:00Z", created: "2026-07-15T10:00:00Z" },
    ]);
    const reply = JSON.stringify({
      themes: ["Pricing", "Onboarding"],
      workedOn: ["Shipped onboarding"],
      decisions: ["Usage-based pricing"],
      achievements: ["Launched"],
      learned: ["Users prefer simplicity"],
      openQuestions: ["What about enterprise?"],
      keyNoteLinks: ["A.md", "GHOST.md"], // GHOST should be dropped
    });
    const report = await generateReport("week", cfg(), { store, router: routerReturning(reply) }, new Date("2026-07-16T12:00:00Z"));
    assert.deepStrictEqual(report.content.themes, ["Pricing", "Onboarding"]);
    assert.strictEqual(report.content.keyNoteLinks.length, 1, "hallucinated note id dropped");
    assert.strictEqual(report.content.keyNoteLinks[0].id, "A.md");
    assert.ok(store.written.length === 1, "report note written");
    assert.ok(store.written[0].id.startsWith("Goals & Reviews/Reports/"), "saved under Reports folder");
    assert.ok(store.written[0].content.includes("## Themes"), "markdown rendered");
    ok("generateReport parses JSON, drops hallucinated links, writes a note");
  }

  // 3) Report with zero notes → valid quiet report, no AI call.
  {
    const store = fakeStore([]);
    let called = false;
    const router = new ProviderRouter(() => stubReply((called = true) && "{}"));
    const report = await generateReport("month", cfg(), { store, router }, new Date("2026-07-16T12:00:00Z"));
    assert.strictEqual(report.noteCount, 0);
    assert.strictEqual(called, false, "no provider called for an empty period");
    assert.ok(store.written.length === 1, "quiet report still written");
    ok("generateReport with no notes produces a quiet report without calling AI");
  }

  // 3b) Scheduler guard: reportExists is false before, true after generation
  //     (so the scheduler won't double-generate for the same period).
  {
    const store = fakeStore([
      { id: "A.md", title: "A note", body: "content", modified: "2026-07-16T10:00:00Z", created: "2026-07-16T10:00:00Z" },
    ]);
    const now = new Date("2026-07-16T12:00:00Z");
    assert.strictEqual(reportExists(store, "week", now), false, "no report yet");
    await generateReport("week", cfg(), { store, router: routerReturning('{"themes":["t"]}') }, now);
    assert.strictEqual(reportExists(store, "week", now), true, "report exists after generation");
    assert.strictEqual(listReports(store).length, 1, "one report listed");
    ok("reportExists guard flips false→true after generation (scheduler dedupe)");
  }

  // 4) analyze parses JSON + returns context notes.
  {
    const store = fakeStore([
      { id: "n1.md", title: "Strategy basics", body: "Strategy is about choices and trade-offs." },
      { id: "n2.md", title: "Positioning", body: "Positioning defines your market." },
    ]);
    const reply = JSON.stringify({ summary: "Good coverage", gaps: [{ gap: "No pricing", why: "Needed" }], suggestions: ["Add pricing note"] });
    const result = await analyze("gaps", "strategy", cfg(), { store, embeddings: noEmbeddings, router: routerReturning(reply) });
    assert.strictEqual(result.kind, "gaps");
    assert.strictEqual(result.data.gaps[0].gap, "No pricing");
    assert.ok(result.contextNotes.length >= 1, "context notes attached");
    ok("analyze(gaps) parses JSON and attaches context notes");
  }

  // 5) analyze compare requires 2+ targets.
  {
    const store = fakeStore([{ id: "n1.md", title: "A", body: "x" }]);
    await assert.rejects(
      () => analyze("compare", ["n1.md"], cfg(), { store, embeddings: noEmbeddings, router: routerReturning("{}") }),
      /at least two/
    );
    ok("analyze(compare) rejects a single target");
  }

  // 6) analyze with no matching context → non-AI empty result.
  {
    const store = fakeStore([{ id: "n1.md", title: "Zebras", body: "stripes" }]);
    let called = false;
    const router = new ProviderRouter(() => stubReply((called = true) && "{}"));
    const result = await analyze("gaps", "quantum-cryptography-xyz", cfg(), { store, embeddings: noEmbeddings, router });
    assert.strictEqual(result.data.empty, true);
    assert.strictEqual(called, false, "no AI call when there is no context");
    ok("analyze with no context returns an empty result without calling AI");
  }

  // 7) SM-2-lite math.
  {
    // Grades → qualities.
    assert.strictEqual(gradeToQuality("again"), 1);
    assert.strictEqual(gradeToQuality("good"), 4);
    assert.strictEqual(gradeToQuality("easy"), 5);
    assert.strictEqual(gradeToQuality(3), 3);

    // First good review → interval 1, reps 1.
    let s = sm2({ ease: 2.5, interval: 0, repetitions: 0 }, 4);
    assert.strictEqual(s.repetitions, 1);
    assert.strictEqual(s.interval, 1);
    // Second good → interval 6.
    s = sm2(s, 4);
    assert.strictEqual(s.repetitions, 2);
    assert.strictEqual(s.interval, 6);
    // Third good → interval = round(6 * ease).
    const before = s.ease;
    s = sm2(s, 5);
    assert.strictEqual(s.interval, Math.round(6 * before), "interval grows by ease");
    assert.ok(s.ease >= before, "quality 5 does not lower ease");

    // Lapse resets streak to interval 1.
    const lapsed = sm2({ ease: 2.5, interval: 30, repetitions: 5 }, 1);
    assert.strictEqual(lapsed.repetitions, 0);
    assert.strictEqual(lapsed.interval, 1);
    assert.ok(lapsed.ease < 2.5, "lapse lowers ease");

    // Ease floor at 1.3 after repeated hard grades.
    let e = { ease: 1.3, interval: 1, repetitions: 1 };
    for (let i = 0; i < 5; i++) e = sm2(e, 3);
    assert.ok(e.ease >= 1.3, "ease never drops below 1.3");

    // nextDue moves the date forward by the interval.
    const base = Date.parse("2026-07-16T00:00:00Z");
    const due = nextDue(6, base);
    assert.strictEqual(due.slice(0, 10), "2026-07-22", "nextDue adds interval days");
    ok("SM-2-lite: growth, lapse reset, ease floor, due-date math");
  }

  // 8) On This Day — month-day match, past-only, correct buckets.
  {
    const now = new Date("2026-07-16T12:00:00Z");
    const store = fakeStore([
      { id: "yearAgo.md", title: "Last year today", created: "2025-07-16T09:00:00Z" }, // 1 year → years bucket
      { id: "monthsAgo.md", title: "Months back", created: "2026-05-16T09:00:00Z" },   // same day-of-month, wrong month → NOT a match (needs same MONTH+DAY)
      { id: "weekAgo.md", title: "A few weeks", created: "2026-06-16T09:00:00Z" },      // wrong month → NOT a match
      { id: "twoYears.md", title: "Two years", modified: "2024-07-16T09:00:00Z" },      // 2 years, modified → years bucket
      { id: "today.md", title: "Today only", created: "2026-07-16T08:00:00Z" },         // today → excluded
      { id: "future.md", title: "Future", created: "2027-07-16T08:00:00Z" },            // future → excluded
      { id: "other.md", title: "Different day", created: "2025-03-02T08:00:00Z" },       // different day → excluded
    ]);
    const r = onThisDay(store, now);
    const ids = r.groups.flatMap((g) => g.notes.map((n) => n.id));
    assert.ok(ids.includes("yearAgo.md"), "year-ago same month-day matched");
    assert.ok(ids.includes("twoYears.md"), "two-years-ago (modified) matched");
    assert.ok(!ids.includes("today.md"), "today excluded");
    assert.ok(!ids.includes("future.md"), "future excluded");
    assert.ok(!ids.includes("monthsAgo.md"), "different month excluded (needs same month+day)");
    assert.ok(!ids.includes("other.md"), "different day excluded");
    const yearsGroup = r.groups.find((g) => g.bucket === "years");
    assert.ok(yearsGroup && yearsGroup.notes.length === 2, "both year+ notes in the years bucket");
    ok("onThisDay matches same month-day in the past, excludes today/future/other days");
  }

  // 9) Resurface — excludes recently-modified, orders by centrality.
  {
    const now = Date.parse("2026-07-16T12:00:00Z");
    const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();
    const store = fakeStore([
      // Central hub (linked by two others), untouched 60 days → should surface.
      { id: "hub.md", title: "Hub idea", modified: daysAgo(60) },
      { id: "spoke1.md", title: "Spoke one", modified: daysAgo(40), outlinks: ["hub.md"] },
      { id: "spoke2.md", title: "Spoke two", modified: daysAgo(40), outlinks: ["hub.md"] },
      // Recently modified → excluded even though it exists.
      { id: "fresh.md", title: "Fresh note", modified: daysAgo(2), outlinks: ["hub.md"] },
    ]);
    const r = resurface(store, noEmbeddings, { minDays: 21, limit: 10, now });
    const ids = r.notes.map((n) => n.id);
    assert.ok(!ids.includes("fresh.md"), "recently modified note excluded");
    assert.ok(ids.includes("hub.md"), "old central note surfaced");
    // hub should rank first (highest centrality).
    assert.strictEqual(r.notes[0].id, "hub.md", "most central note ranked first");
    assert.strictEqual(r.usedEmbeddings, false, "keyless path (no embeddings)");
    ok("resurface excludes recent notes and ranks by centrality (keyless)");
  }

  // 10) reportWindow + isoWeek + inWindow sanity.
  {
    const w = reportWindow("week", new Date("2026-07-16T12:00:00Z")); // Thu
    assert.ok(inWindow("2026-07-16T09:00:00Z", w), "today in the weekly window");
    assert.ok(!inWindow("2026-07-01T09:00:00Z", w), "two weeks prior not in window");
    assert.ok(/^2026-W\d\d$/.test(w.slug), "weekly slug shape");
    const m = reportWindow("month", new Date("2026-07-16T12:00:00Z"));
    assert.strictEqual(m.slug, "2026-07", "monthly slug");
    assert.ok(inWindow("2026-07-05T12:00:00Z", m) && inWindow("2026-07-20T12:00:00Z", m), "month spans its days");
    assert.ok(!inWindow("2026-06-20T12:00:00Z", m) && !inWindow("2026-08-05T12:00:00Z", m), "adjacent months excluded");
    const iw = isoWeek(new Date("2026-01-01T12:00:00Z"));
    assert.ok(iw.week >= 1 && iw.week <= 53, "isoWeek in range");
    ok("reportWindow / inWindow / isoWeek behave");
  }

  console.log(`\n${passed} checks passed.`);
}

main().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});
