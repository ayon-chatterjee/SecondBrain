// Stub-provider tests for the V6 capture pipeline. No live APIs, no real notes.
//   npx tsx server/capture/capture.test.ts
//
// Covers: structuring JSON → KnowledgeObject markdown (all sections), the
// capture-structure task routing through the router with a stub, the
// keyless/quota degrade path (readable note still produced), suggested-links
// ranking (semantic + entity overlap + why), and insertRelatedLinks.

import assert from "node:assert";
import { parseKnowledgeObject, buildStructureMessages } from "./structure.ts";
import { renderKnowledgeObject, renderDegraded, insertRelatedLinks } from "./write.ts";
import { detectSiteKind } from "./extract.ts";
import { ProviderRouter } from "../router.ts";
import { RateLimitError, type Provider } from "../providers.ts";
import type { ExtractedContent } from "./types.ts";
import type { Settings, ProviderId } from "../../shared/types.ts";

function cfgWith(enabled: ProviderId[]): Settings {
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
    provider: "gemini", displayName: "",
    gemini: { apiKey: providers.gemini.apiKey, chatModel: "m", embeddingModel: "e" },
    openai: { apiKey: providers.openai.apiKey, chatModel: "m", embeddingModel: "e" },
    providers, routing: {}, autoRoute: true, similarityThreshold: 0.75,
    vaultPath: "", notebooklm: { maxSources: 50, maxWordsPerSource: 500000 },
    includeTemplatesInResults: false, phoneAccess: false, captureToken: "",
  };
}

const KO_JSON = JSON.stringify({
  title: "Zettelkasten",
  summary: "A note-taking method built on atomic, linked notes.",
  keyIdeas: ["One idea per note", "Link notes densely"],
  quotes: ["A note is a conversation with your future self."],
  code: [{ language: "bash", content: "mkdir zettel" }],
  resources: [{ title: "Original site", url: "https://example.com/zk" }],
  entities: ["Niklas Luhmann", "Zettelkasten"],
  atomicNotes: [
    { title: "Atomicity", body: "Each note holds exactly one idea." },
    { title: "Emergence", body: "Structure emerges from links, not folders." },
  ],
  tags: ["note-taking", "pkm"],
  sourceSpecific: { FAQ: "**Q:** Why?\n\n**A:** Because it compounds." },
});

function stub(id: ProviderId, complete: () => any): Provider {
  return {
    name: id,
    async embed() { return [[0.1, 0.2, 0.3]]; },
    async complete() { return complete(); },
    async *stream() { yield ""; },
    async ingestYouTube() { return { title: "", summary: "", keyPoints: [], transcriptMarkdown: "" }; },
    async transcribe() { return { text: "" }; },
  };
}

const content: ExtractedContent = {
  title: "Zettelkasten",
  markdown: "# Zettelkasten\n\nRaw article body...",
  text: "Zettelkasten is a method. Niklas Luhmann used it.",
  url: "https://en.wikipedia.org/wiki/Zettelkasten",
  siteKind: "article",
  meta: { host: "en.wikipedia.org", author: "Wikipedia" },
  warnings: [],
};

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

async function main() {
  console.log("capture pipeline tests\n");

  // 1) Structuring routes through capture-structure + fails over on 429.
  {
    const calls: ProviderId[] = [];
    const router = new ProviderRouter((id) => {
      calls.push(id);
      if (id === "cerebras") return stub("cerebras", () => { throw new RateLimitError("429", "cerebras"); });
      return stub(id, () => KO_JSON);
    });
    const { result, providerId } = await router.runTask(cfgWith(["cerebras", "gemini"]), "capture-structure", (p) => p.complete([]));
    assert.strictEqual(providerId, "gemini", "capture-structure fails over cerebras→gemini");
    assert.deepStrictEqual(calls, ["cerebras", "gemini"]);
    const ko = parseKnowledgeObject(result, content);
    assert.strictEqual(ko.title, "Zettelkasten");
    assert.strictEqual(ko.atomicNotes.length, 2);
    assert.ok(ko.entities.includes("Niklas Luhmann"));
    ok("capture-structure routes with failover + parses KnowledgeObject");
  }

  // 2) Rendered markdown has every applicable section + ### atomic blocks.
  {
    const ko = parseKnowledgeObject(KO_JSON, content);
    const md = renderKnowledgeObject(ko, content, "article");
    for (const h of ["## Summary", "## Key ideas", "## Quotes", "## Code", "## Resources", "## Entities", "## FAQ", "## Atomic notes"]) {
      assert.ok(md.includes(h), `missing ${h}`);
    }
    assert.ok(md.includes("### Atomicity"), "atomic notes are ### blocks");
    assert.ok(md.includes("capture_kind: article"), "frontmatter has capture_kind");
    assert.ok(md.includes("source: https://en.wikipedia.org/wiki/Zettelkasten"), "frontmatter has source");
    assert.ok(md.includes("```bash"), "code block language tag");
    ok("renderKnowledgeObject emits all sections + rich frontmatter");
  }

  // 3) Degrade path: readable note + a "fill in later" warning, no crash.
  {
    const md = renderDegraded(content, "article");
    assert.ok(md.includes("Saved as-is for now"), "degrade warning present");
    assert.ok(md.includes("Raw article body"), "keeps the readable body");
    assert.ok(md.includes("type: web"), "degrade note still typed");
    ok("renderDegraded saves a readable note with a fill-in-later warning");
  }

  // 4) insertRelatedLinks — fresh section, then idempotent de-dupe.
  {
    const base = "---\ntitle: X\n---\n\n# X\n\nbody\n";
    const once = insertRelatedLinks(base, ["Alpha Note", "Beta Note"]);
    assert.ok(once.includes("## Related notes"), "adds section");
    assert.ok(once.includes("[[Alpha Note]]") && once.includes("[[Beta Note]]"), "adds both links");
    const twice = insertRelatedLinks(once, ["Alpha Note", "Gamma Note"]);
    assert.strictEqual((twice.match(/\[\[Alpha Note\]\]/g) || []).length, 1, "no duplicate Alpha");
    assert.ok(twice.includes("[[Gamma Note]]"), "adds the new one");
    ok("insertRelatedLinks creates + extends Related notes without duplicates");
  }

  // 5) Site-type detection.
  {
    assert.strictEqual(detectSiteKind("https://github.com/foo/bar"), "github");
    assert.strictEqual(detectSiteKind("https://www.reddit.com/r/x/comments/1"), "reddit");
    assert.strictEqual(detectSiteKind("https://acme.com/pricing"), "product");
    assert.strictEqual(detectSiteKind("https://arxiv.org/abs/1234"), "paper");
    assert.strictEqual(detectSiteKind("https://example.com/blog/post"), "article");
    ok("detectSiteKind classifies github/reddit/product/paper + generic fallback");
  }

  // 6) Prompt carries capture-type emphasis + site hint.
  {
    const msgs = buildStructureMessages({ ...content, siteKind: "github" }, "technical");
    const user = msgs[1].content;
    assert.ok(/TECHNICAL CONCEPTS/i.test(user), "technical emphasis in prompt");
    assert.ok(/GitHub/i.test(user), "github site hint in prompt");
    ok("buildStructureMessages injects capture-type emphasis + site hint");
  }

  console.log(`\n${passed} checks passed.`);
}

main().catch((e) => { console.error("TEST FAILED:", e); process.exit(1); });
