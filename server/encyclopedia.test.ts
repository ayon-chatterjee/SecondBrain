// V7-P4 encyclopedia unit tests — stub provider + in-memory fakes, no live API,
// no real vault. Run with:  npx tsx server/encyclopedia.test.ts
//
// Covers:
//   • JSON parse + related-candidate filtering (no hallucinated links)
//   • markdown render: source-note backlinks + related wikilinks + frontmatter
//   • incremental hash cache: unchanged entity is SKIPPED; an edited source
//     re-queues (source-hash invalidation)
//   • QuotaGuard 429 pause → resume (a rate-limited generation retries after
//     the cooldown lifts, with no manual step)
//   • keyless list() + status() work with NO usable provider

import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import matter from "gray-matter";

import {
  EncyclopediaEngine,
  normalizeEncyclopediaContent,
  renderEncyclopediaMarkdown,
  buildEncyclopediaMessages,
} from "./intelligence/encyclopedia.ts";
import { ProviderRouter } from "./router.ts";
import type { Settings, ProviderId, NoteMeta, EntityRef, EntityType } from "../shared/types.ts";

let passed = 0;
function ok(name: string) {
  passed++;
  console.log(`  ✓ ${name}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A Settings with NO usable provider (keyless) unless ids given.
function cfg(enabled: ProviderId[] = []): Settings {
  const providers: any = {};
  for (const id of ["gemini", "openai", "groq", "cerebras", "openrouter"] as ProviderId[]) {
    providers[id] = { apiKey: enabled.includes(id) ? "k" : "", chatModel: "m", enabled: enabled.includes(id) };
  }
  return {
    provider: "gemini",
    displayName: "",
    gemini: { apiKey: "", chatModel: "m", embeddingModel: "e" },
    openai: { apiKey: "", chatModel: "m", embeddingModel: "e" },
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

// A minimal VaultStore-shaped fake with mutable bodies (so we can "edit" a note).
function fakeStore(notes: { id: string; title: string; body?: string; frontmatter?: any }[]) {
  const metas = new Map<string, NoteMeta>();
  const bodies = new Map<string, string>();
  const raws = new Map<string, string>();
  const written: { id: string; content: string }[] = [];
  for (const n of notes) {
    metas.set(n.id, {
      id: n.id, title: n.title, path: n.id, type: "note", tags: [],
      folder: n.id.includes("/") ? n.id.slice(0, n.id.lastIndexOf("/")) : "",
      outlinks: [], wordCount: 0, modified: "2026-07-17T10:00:00Z", created: "2026-07-17T10:00:00Z",
    });
    bodies.set(n.id, n.body || "");
  }
  return {
    written,
    setBody(id: string, body: string) { bodies.set(id, body); },
    has: (id: string) => metas.has(id),
    getMeta: (id: string) => metas.get(id),
    list: () => [...metas.values()],
    get: (id: string) => {
      if (!metas.has(id)) return undefined;
      const raw = raws.get(id) ?? bodies.get(id) ?? "";
      const parsed = matter(raw);
      return { ...metas.get(id)!, body: parsed.content || raw, raw, frontmatter: parsed.data || {}, backlinks: [] };
    },
    write: (id: string, content: string) => {
      written.push({ id, content });
      raws.set(id, content);
      const parsed = matter(content);
      if (!metas.has(id)) {
        metas.set(id, {
          id, title: path.basename(id, ".md"), path: id, type: "note", tags: [],
          folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "",
          outlinks: [], wordCount: 0, modified: new Date().toISOString(), created: new Date().toISOString(),
        });
      }
      bodies.set(id, parsed.content || content);
      return metas.get(id)!;
    },
  } as any;
}

// A minimal EntityEngine-shaped fake exposing only what encyclopedia.ts calls.
function fakeEntities(
  refs: EntityRef[],
  neighbors: Record<string, { name: string; weight: number }[]> = {}
) {
  const byKey = new Map(refs.map((r) => [r.name.toLowerCase(), r] as const));
  return {
    allEntities: () => refs.slice(),
    getEntity: (name: string) => byKey.get(name.toLowerCase()),
    neighborsOfEntity: (name: string) => neighbors[name.toLowerCase()] || [],
    notesForEntity: (name: string) => byKey.get(name.toLowerCase())?.noteRefs.map((r) => ({ id: r.id, title: r.title })) || [],
  } as any;
}

function entity(name: string, type: EntityType, noteIds: { id: string; title: string }[]): EntityRef {
  return { name, type, mentionCount: noteIds.length, noteRefs: noteIds.map((n) => ({ ...n, count: 1 })) };
}

const goodReply = JSON.stringify({
  definition: "A usage-based pricing model.",
  whyItMatters: "It's the core of your monetization.",
  yourTake: "Simpler beats seat-based for your users.",
  related: ["Onboarding", "GHOST"], // GHOST not a candidate → dropped
});

async function main() {
  console.log("encyclopedia tests\n");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "encyc-test-"));
  const cachePath = () => path.join(fs.mkdtempSync(path.join(tmp, "c-")), "encyclopedia.json");

  // 1) normalize filters related to the offered candidates only.
  {
    const norm = normalizeEncyclopediaContent(JSON.parse(goodReply), ["Onboarding", "Billing"]);
    assert.deepStrictEqual(norm.related, ["Onboarding"], "hallucinated related dropped");
    assert.strictEqual(norm.definition, "A usage-based pricing model.");
    ok("normalizeEncyclopediaContent filters related to candidates; keeps fields");
  }

  // 1b) buildEncyclopediaMessages includes entity, candidates, and passages.
  {
    const msgs = buildEncyclopediaMessages(
      "Pricing", "concept",
      [{ id: "A.md", title: "Pricing model", excerpt: "usage based" }],
      ["Onboarding"]
    );
    assert.strictEqual(msgs.length, 2);
    assert.ok(msgs[1].content.includes("Pricing"));
    assert.ok(msgs[1].content.includes("Onboarding"));
    assert.ok(msgs[1].content.includes("usage based"));
    ok("buildEncyclopediaMessages carries entity, candidates, passages");
  }

  // 2) render → frontmatter + source backlinks + related wikilinks.
  {
    const store = fakeStore([{ id: "A.md", title: "Pricing model" }]);
    const md = renderEncyclopediaMarkdown(
      "Pricing", "concept",
      { definition: "d", whyItMatters: "w", yourTake: "t", appearances: [{ id: "A.md", title: "Pricing model" }], related: ["Onboarding"] },
      store
    );
    assert.ok(md.startsWith("---\n"), "has frontmatter");
    assert.ok(/type: encyclopedia/.test(md));
    assert.ok(/entity_type: concept/.test(md));
    assert.ok(md.includes("[[Pricing model]]"), "source note backlink present");
    assert.ok(md.includes("[[Onboarding]]"), "related wikilink present");
    ok("renderEncyclopediaMarkdown writes frontmatter + backlinks + related links");
  }

  // 3) Incremental hash cache: generate once, then unchanged → SKIP; edit → re-queue.
  {
    const refs = [entity("Pricing", "concept", [{ id: "A.md", title: "Pricing model" }, { id: "B.md", title: "Billing notes" }])];
    const store = fakeStore([
      { id: "A.md", title: "Pricing model", body: "We chose usage-based pricing." },
      { id: "B.md", title: "Billing notes", body: "Invoices monthly." },
    ]);
    const entities = fakeEntities(refs, { pricing: [{ name: "Onboarding", weight: 1 }] });
    let calls = 0;
    const eng = new EncyclopediaEngine(store, entities, new ProviderRouter(), {
      cachePath: cachePath(),
      completeStub: async () => { calls++; return goodReply; },
      guardOptions: { minIntervalMs: 1, pauseMs: 50 },
    });

    const first = eng.rebuild(cfg([]));
    assert.strictEqual(first.queued, 1, "one page queued initially");
    await sleep(60);
    assert.strictEqual(calls, 1, "provider called once");
    assert.strictEqual(store.written.length, 1, "one encyclopedia note written");
    assert.ok(store.written[0].id === "Encyclopedia/Pricing.md", "written under Encyclopedia/");
    // The generated page links back to BOTH source notes.
    assert.ok(store.written[0].content.includes("[[Pricing model]]") && store.written[0].content.includes("[[Billing notes]]"), "links back to source notes");

    // Unchanged → nothing re-queued, no extra provider call.
    const second = eng.rebuild(cfg([]));
    assert.strictEqual(second.queued, 0, "unchanged entity is skipped (hash hit)");
    await sleep(20);
    assert.strictEqual(calls, 1, "no extra provider call for unchanged entity");

    // Edit a source note → source hash changes → re-queue + regenerate.
    store.setBody("A.md", "We switched to tiered pricing.");
    const third = eng.rebuild(cfg([]));
    assert.strictEqual(third.queued, 1, "edited source re-queues the page");
    await sleep(60);
    assert.strictEqual(calls, 2, "provider called again after source edit");
    ok("incremental cache: skips unchanged, regenerates on source edit");
  }

  // 4) QuotaGuard 429 pause → resume: first attempt 429s, retries after cooldown.
  {
    const refs = [entity("Pricing", "concept", [{ id: "A.md", title: "Pricing model" }, { id: "B.md", title: "B" }])];
    const store = fakeStore([
      { id: "A.md", title: "Pricing model", body: "usage-based" },
      { id: "B.md", title: "B", body: "x" },
    ]);
    const entities = fakeEntities(refs);
    let attempt = 0;
    const eng = new EncyclopediaEngine(store, entities, new ProviderRouter(), {
      cachePath: cachePath(),
      // Short pause so the test is fast; long enough to observe the paused flag.
      guardOptions: { minIntervalMs: 1, pauseMs: 120 },
      completeStub: async () => {
        attempt++;
        if (attempt === 1) throw new Error("429 Too Many Requests: RESOURCE_EXHAUSTED");
        return goodReply;
      },
    });

    eng.rebuild(cfg([]));
    await sleep(30);
    // After the 429, the lane should be paused and the note not yet written.
    assert.strictEqual(eng.pausedForQuota, true, "paused after a 429");
    assert.strictEqual(store.written.length, 0, "nothing written while paused");
    const st = eng.status();
    assert.strictEqual(st.pausedForQuota, true, "status reflects the pause");
    // Wait out the cooldown → the job retries and succeeds.
    await sleep(160);
    assert.strictEqual(attempt, 2, "generation retried after cooldown");
    assert.strictEqual(store.written.length, 1, "page written after resume");
    assert.strictEqual(eng.pausedForQuota, false, "pause lifted after resume");
    ok("QuotaGuard pauses on 429 and resumes generation on its own");
  }

  // 5) Keyless: rebuild throws (no provider), but list() + status() still work.
  {
    // Seed a store that already contains an encyclopedia note on disk.
    const pageMd =
      `---\ntype: encyclopedia\nentity: "Pricing"\nentity_type: concept\nupdated: 2026-07-17\n---\n\n# Pricing\n\ncontent\n`;
    const store = fakeStore([{ id: "Encyclopedia/Pricing.md", title: "Pricing", body: pageMd }]);
    // Re-write it through the store so raw frontmatter parses.
    store.write("Encyclopedia/Pricing.md", pageMd);
    const refs = [entity("Pricing", "concept", [{ id: "A.md", title: "A" }, { id: "B.md", title: "B" }])];
    const eng = new EncyclopediaEngine(store, fakeEntities(refs), new ProviderRouter(), { cachePath: cachePath() });

    // No usable provider → rebuild throws NoKeyError.
    let threw = false;
    try { eng.rebuild(cfg([])); } catch { threw = true; }
    assert.strictEqual(threw, true, "rebuild throws keyless");

    // list() reads the note off disk regardless of key.
    const pages = eng.list();
    assert.strictEqual(pages.length, 1, "keyless list finds the page");
    assert.strictEqual(pages[0].entity, "Pricing");
    assert.strictEqual(pages[0].entityType, "concept");
    assert.strictEqual(pages[0].mentionCount, 2, "list enriches with live mention count");

    // status() computes eligible/stale counts with no key.
    const st = eng.status();
    assert.strictEqual(st.total, 1, "one eligible entity");
    assert.strictEqual(st.stale, 1, "page not in cache → counted stale");
    assert.strictEqual(st.running, false);
    assert.strictEqual(st.pausedForQuota, false);

    // pageIdForEntity finds the on-disk page by deterministic path.
    assert.strictEqual(eng.pageIdForEntity("pricing"), "Encyclopedia/Pricing.md");
    assert.strictEqual(eng.pageIdForEntity("nonexistent"), null);
    ok("keyless: rebuild throws, but list/status/pageIdForEntity work");
  }

  // cleanup temp dir
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\n${passed} checks passed.`);
}

main().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});
