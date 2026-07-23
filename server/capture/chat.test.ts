// Chat Import tests (V6 P2). No live third-party pages, no user quota:
// deterministic HTML fixtures + a stub router. Run:
//   npx tsx server/capture/chat.test.ts
//
// Covers: provider detection by URL; a ChatGPT-style __NEXT_DATA__ fixture →
// correct structured messages (no AI); a plain-HTML fixture → AI-reconstruct
// path invoked (stub router returns canned JSON); a private/404 fixture →
// friendly ProviderError; and chat structuring → the plan's note sections.

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectChatProvider,
  isChatShareUrl,
  fetchChat,
  type FetchImpl,
} from "./chat.ts";
import { parseChatKnowledgeObject, buildChatMessages } from "./structure.ts";
import { renderChatNote, renderDegradedChat } from "./write.ts";
import { ProviderRouter } from "../router.ts";
import { ProviderError, type Provider } from "../providers.ts";
import type { Settings, ProviderId } from "../../shared/types.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => fs.readFileSync(path.join(HERE, "__fixtures__", name), "utf8");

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
    includeTemplatesInResults: false, phoneAccess: false,
  } as Settings;
}

function stub(id: ProviderId, complete: () => any): Provider {
  return {
    name: id,
    async embed() { return [[0.1, 0.2, 0.3]]; },
    async complete() { return complete(); },
    async *stream() { yield ""; },
    async ingestYouTube() { return { title: "", summary: "", keyPoints: [], transcriptMarkdown: "" }; },
    async transcribe() { return { text: "" }; },
  } as unknown as Provider;
}

/** A FetchImpl that returns a fixture body with a chosen status. */
function fixtureFetch(html: string, status = 200): FetchImpl {
  return async () => ({ ok: status >= 200 && status < 300, status, async text() { return html; } });
}

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

async function main() {
  console.log("chat import tests\n");

  // 1) Provider detection by URL (all six providers + negatives).
  {
    assert.strictEqual(detectChatProvider("https://chatgpt.com/share/abc"), "chatgpt");
    assert.strictEqual(detectChatProvider("https://chat.openai.com/share/abc"), "chatgpt");
    assert.strictEqual(detectChatProvider("https://claude.ai/share/abc"), "claude");
    assert.strictEqual(detectChatProvider("https://gemini.google.com/share/abc"), "gemini");
    assert.strictEqual(detectChatProvider("https://g.co/gemini/share/abc"), "gemini");
    assert.strictEqual(detectChatProvider("https://www.perplexity.ai/search/abc"), "perplexity");
    assert.strictEqual(detectChatProvider("https://grok.com/share/abc"), "grok");
    assert.strictEqual(detectChatProvider("https://x.com/i/grok?conversation=123"), "grok");
    assert.strictEqual(detectChatProvider("https://chat.deepseek.com/share/abc"), "deepseek");
    assert.strictEqual(detectChatProvider("https://en.wikipedia.org/wiki/Zettelkasten"), null);
    assert.strictEqual(detectChatProvider("https://chatgpt.com/"), null);
    assert.ok(isChatShareUrl("https://claude.ai/share/x") && !isChatShareUrl("https://example.com"));
    ok("detectChatProvider recognises all six providers + rejects non-share URLs");
  }

  // 2) ChatGPT __NEXT_DATA__ fixture → correct structured messages, NO AI call.
  {
    let aiCalled = false;
    const router = new ProviderRouter((id) => { aiCalled = true; return stub(id, () => "{}"); });
    const chat = await fetchChat("https://chatgpt.com/share/abc", {
      cfg: cfgWith(["cerebras"]),
      router,
      aiAvailable: true, // AI available, but structured parse should win → no call
      fetchImpl: fixtureFetch(fixture("chatgpt-share.html")),
    });
    assert.strictEqual(aiCalled, false, "structured parse must not call the AI");
    assert.strictEqual(chat.provider, "chatgpt");
    assert.strictEqual(chat.reconstructed, false);
    assert.strictEqual(chat.model, "gpt-4o", "picks model slug");
    assert.strictEqual(chat.title, "Explaining the Zettelkasten method");
    assert.strictEqual(chat.messages.length, 4, "4 turns parsed");
    assert.strictEqual(chat.messages[0].role, "user");
    assert.ok(chat.messages[0].content.includes("Zettelkasten method and who invented it"));
    assert.strictEqual(chat.messages[1].role, "assistant");
    assert.ok(chat.messages[1].content.includes("Niklas Luhmann"), "assistant answer captured");
    assert.ok(chat.messages[1].content.includes("mkdir zettelkasten"), "code kept in content");
    ok("ChatGPT __NEXT_DATA__ fixture → 4 role-tagged messages, model, title (no AI)");
  }

  // 3) Plain-HTML fixture (no JSON) → AI reconstruction path invoked (stubbed).
  {
    const CANNED = JSON.stringify({
      title: "Spaced repetition best practices",
      messages: [
        { role: "user", content: "What are the best practices for spaced repetition?" },
        { role: "assistant", content: "Review at increasing intervals; one idea per card; study daily." },
      ],
    });
    const calls: ProviderId[] = [];
    const router = new ProviderRouter((id) => { calls.push(id); return stub(id, () => CANNED); });
    const chat = await fetchChat("https://www.perplexity.ai/search/abc", {
      cfg: cfgWith(["cerebras"]),
      router,
      aiAvailable: true,
      fetchImpl: fixtureFetch(fixture("perplexity-plain.html")),
    });
    assert.ok(calls.length > 0, "AI reconstruct path was invoked");
    assert.strictEqual(chat.provider, "perplexity");
    assert.strictEqual(chat.reconstructed, true, "flagged as reconstructed");
    assert.strictEqual(chat.messages.length, 2);
    assert.strictEqual(chat.messages[0].role, "user");
    assert.ok(chat.messages[1].content.includes("increasing intervals"));
    ok("plain-HTML fixture → AI-reconstruct path invoked, canned JSON parsed");
  }

  // 3b) Plain-HTML fixture with AI UNAVAILABLE → degraded readable-text result.
  {
    const router = new ProviderRouter(() => stub("cerebras", () => "{}"));
    const chat = await fetchChat("https://www.perplexity.ai/search/abc", {
      cfg: cfgWith([]),
      router,
      aiAvailable: false,
      fetchImpl: fixtureFetch(fixture("perplexity-plain.html")),
    });
    assert.strictEqual(chat.messages.length, 0, "no structured messages");
    assert.ok(chat.degradedText && chat.degradedText.includes("spaced repetition"), "readable text kept");
    ok("plain-HTML + no AI → degraded conversation with readable text (keyless-safe)");
  }

  // 4) Private/404 fixture → friendly ProviderError (both marker + HTTP 404).
  {
    const router = new ProviderRouter(() => stub("cerebras", () => "{}"));
    // 4a: 200 body with a "conversation not found" marker.
    await assert.rejects(
      () => fetchChat("https://claude.ai/share/gone", {
        cfg: cfgWith([]), router, aiAvailable: false,
        fetchImpl: fixtureFetch(fixture("claude-private.html"), 200),
      }),
      (e: any) => e instanceof ProviderError && /private|expired|couldn't be read|not be found|couldn't be found/i.test(e.message),
      "marker page → friendly ProviderError"
    );
    // 4b: hard HTTP 404.
    await assert.rejects(
      () => fetchChat("https://claude.ai/share/gone", {
        cfg: cfgWith([]), router, aiAvailable: false,
        fetchImpl: fixtureFetch("<html><body>nope</body></html>", 404),
      }),
      (e: any) => e instanceof ProviderError && /deleted|expired|couldn't be found/i.test(e.message),
      "HTTP 404 → friendly ProviderError"
    );
    // 4c: HTTP 403 private.
    await assert.rejects(
      () => fetchChat("https://claude.ai/share/private", {
        cfg: cfgWith([]), router, aiAvailable: false,
        fetchImpl: fixtureFetch("<html><body>forbidden</body></html>", 403),
      }),
      (e: any) => e instanceof ProviderError && /private|login/i.test(e.message),
      "HTTP 403 → friendly private ProviderError"
    );
    ok("private / 404 / 403 → friendly ProviderError (no crash, no noise saved)");
  }

  // 5) Chat structuring JSON → KnowledgeObject with the plan's chat fields.
  {
    const chat = {
      provider: "chatgpt" as const,
      title: "Zettelkasten",
      model: "gpt-4o",
      reconstructed: false,
      messages: [
        { role: "user" as const, content: "What is Zettelkasten?" },
        { role: "assistant" as const, content: "A linked atomic-note method by Niklas Luhmann." },
      ],
    };
    const KO_JSON = JSON.stringify({
      title: "Zettelkasten method",
      summary: "A discussion of the Zettelkasten note-taking method.",
      questionsAsked: ["What is the Zettelkasten method?", "How does it differ from folders?"],
      keyLearnings: ["It uses atomic, densely linked notes", "Structure emerges from links, not folders"],
      code: [{ language: "bash", content: "mkdir zettelkasten" }],
      resources: [{ title: "Luhmann", url: "https://example.com/luhmann" }],
      referencedTopics: ["atomic notes", "knowledge management"],
      entities: ["Niklas Luhmann", "Zettelkasten"],
      atomicNotes: [{ title: "Atomicity", body: "One idea per note." }],
      tags: ["pkm", "note-taking"],
    });
    const ko = parseChatKnowledgeObject(KO_JSON, chat);
    assert.strictEqual(ko.captureKind, "chat");
    assert.strictEqual(ko.questionsAsked?.length, 2);
    assert.strictEqual(ko.keyIdeas.length, 2, "keyLearnings → keyIdeas");
    assert.ok(ko.referencedTopics?.includes("atomic notes"));
    assert.ok(ko.entities.includes("Niklas Luhmann"));

    const md = renderChatNote(ko, chat, "https://chatgpt.com/share/abc");
    for (const h of ["## Conversation", "## Summary", "## Questions asked", "## Key learnings", "## Code blocks", "## Resources", "## Referenced topics", "## Atomic notes", "## Entities"]) {
      assert.ok(md.includes(h), `missing ${h}`);
    }
    assert.ok(md.includes("type: chat"), "frontmatter type: chat");
    assert.ok(md.includes("chat_provider: chatgpt"), "frontmatter chat_provider");
    assert.ok(md.includes("chat_model:"), "frontmatter chat_model");
    assert.ok(md.includes("**You:**") && md.includes("**Assistant:**"), "role-tagged transcript");
    assert.ok(md.includes("### Atomicity"), "atomic notes are ### blocks");
    ok("parseChatKnowledgeObject + renderChatNote → all plan sections + chat frontmatter");
  }

  // 6) Degraded chat note (structured transcript, AI skipped) keeps Conversation.
  {
    const chat = {
      provider: "claude" as const, title: "A chat", reconstructed: false,
      messages: [
        { role: "user" as const, content: "hi" },
        { role: "assistant" as const, content: "hello there" },
      ],
    };
    const md = renderDegradedChat(chat, "https://claude.ai/share/abc");
    assert.ok(md.includes("Saved as-is for now"), "degrade warning");
    assert.ok(md.includes("## Conversation") && md.includes("hello there"), "keeps transcript");
    assert.ok(md.includes("type: chat"), "still typed as chat");
    ok("renderDegradedChat keeps the transcript + honest fill-in-later warning");
  }

  // 7) buildChatMessages carries provider + transcript into the prompt.
  {
    const msgs = buildChatMessages({
      provider: "grok", title: "T", model: "grok-2", reconstructed: false,
      messages: [{ role: "user", content: "Q?" }, { role: "assistant", content: "A." }],
    });
    assert.ok(/STRICT JSON/i.test(msgs[0].content), "system rules present");
    assert.ok(/Provider: grok/.test(msgs[1].content), "provider in prompt");
    assert.ok(/\*\*You:\*\*/.test(msgs[1].content), "transcript in prompt");
    ok("buildChatMessages injects provider + role-tagged transcript");
  }

  console.log(`\n${passed} checks passed.`);
}

main().catch((e) => { console.error("TEST FAILED:", e); process.exit(1); });
