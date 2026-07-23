// Stub-provider failover test for the V5 router. Run with:
//   npx tsx server/router.test.ts
//
// No real API keys are used. We inject fake providers where provider #1 throws
// a RateLimitError and provider #2 succeeds, and assert the router advances and
// tags the result with provider #2. Also covers: unsupported-task skip (embed
// chain ignoring a non-embedding provider), cooldown, and all-disabled → NoKey.

import assert from "node:assert";
import { ProviderRouter } from "./router.ts";
import {
  NoKeyError,
  RateLimitError,
  UnsupportedTaskError,
  type Provider,
} from "./providers.ts";
import type { Settings, ProviderId } from "../shared/types.ts";

// Minimal Settings with a chosen set of enabled+keyed providers.
function cfgWith(enabled: ProviderId[], routing: Settings["routing"] = {}, autoRoute = true): Settings {
  const providers: any = {};
  for (const id of ["gemini", "openai", "groq", "cerebras", "openrouter"] as ProviderId[]) {
    providers[id] = {
      apiKey: enabled.includes(id) ? "test-key" : "",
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
    routing,
    autoRoute,
    similarityThreshold: 0.75,
    vaultPath: "",
    notebooklm: { maxSources: 50, maxWordsPerSource: 500000 },
    includeTemplatesInResults: false,
    phoneAccess: false,
    captureToken: "",
  };
}

// A stub provider whose behavior per-method is scripted by the test.
function stub(id: ProviderId, behavior: Partial<Record<"complete" | "embed", () => any>>): Provider {
  return {
    name: id,
    async embed(texts: string[]) {
      if (behavior.embed) return behavior.embed();
      throw new UnsupportedTaskError(`${id} no embed`, id);
    },
    async complete() {
      if (behavior.complete) return behavior.complete();
      return `answer-from-${id}`;
    },
    async *stream() {
      yield `answer-from-${id}`;
    },
    async ingestYouTube() {
      return { title: "", summary: "", keyPoints: [], transcriptMarkdown: "" };
    },
    async transcribe() {
      return { text: `transcribed-by-${id}` };
    },
  };
}

let passed = 0;
function ok(name: string) {
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  console.log("router failover tests\n");

  // 1) Provider #1 rate-limits → router advances to #2 and tags #2.
  {
    const calls: ProviderId[] = [];
    const router = new ProviderRouter((id) => {
      calls.push(id);
      if (id === "groq") return stub("groq", { complete: () => { throw new RateLimitError("429 too many requests", "groq"); } });
      return stub(id, { complete: () => "OK from cerebras" });
    });
    // "format" default order starts [groq, cerebras, ...].
    const cfg = cfgWith(["groq", "cerebras"]);
    const { result, providerId } = await router.runTask(cfg, "format", (p) => p.complete([]));
    assert.strictEqual(providerId, "cerebras", "should fail over to cerebras");
    assert.strictEqual(result, "OK from cerebras");
    assert.deepStrictEqual(calls, ["groq", "cerebras"], "should try groq then cerebras");
    const usage = router.usageSnapshot();
    assert.strictEqual(usage.groq.lastStatus, "rate-limited", "groq marked rate-limited");
    assert.strictEqual(usage.cerebras.lastStatus, "ok", "cerebras marked ok");
    assert.strictEqual(usage.cerebras.callsToday, 1, "cerebras call counted");
    ok("rate-limited #1 → advances to #2, result tagged with #2");
  }

  // 2) Embed chain SKIPS a non-embedding provider (UnsupportedTaskError).
  {
    const router = new ProviderRouter((id) => {
      if (id === "gemini") return stub("gemini", { embed: () => { throw new UnsupportedTaskError("gemini disabled here", "gemini"); } });
      if (id === "openai") return stub("openai", { embed: () => [[1, 2, 3]] });
      return stub(id, {});
    });
    // embed default order [gemini, openai]; gemini "unsupported" → openai.
    const cfg = cfgWith(["gemini", "openai"]);
    const { result, providerId } = await router.runTask(cfg, "embed", (p) => p.embed(["x"]));
    assert.strictEqual(providerId, "openai");
    assert.deepStrictEqual(result, [[1, 2, 3]]);
    ok("embed chain skips unsupported provider → next embedding provider");
  }

  // 3) Groq is in the embed chain by NAME only if enabled — but it has no embed,
  //    so if a manual route puts groq first for embed, it's skipped as unsupported.
  {
    const router = new ProviderRouter((id) => {
      if (id === "groq") return stub("groq", {}); // embed throws UnsupportedTaskError
      if (id === "gemini") return stub("gemini", { embed: () => [[9]] });
      return stub(id, {});
    });
    const cfg = cfgWith(["groq", "gemini"], { embed: ["groq", "gemini"] });
    const { providerId } = await router.runTask(cfg, "embed", (p) => p.embed(["x"]));
    assert.strictEqual(providerId, "gemini", "groq (no embeddings) skipped → gemini");
    ok("manual embed route skips a non-embedding provider");
  }

  // 4) All disabled → NoKeyError.
  {
    const router = new ProviderRouter(() => stub("gemini", {}));
    try {
      await router.runTask(cfgWith([]), "format", (p) => p.complete([]));
      assert.fail("expected NoKeyError");
    } catch (e) {
      assert.ok(e instanceof NoKeyError, "empty chain throws NoKeyError");
    }
    ok("no usable providers → NoKeyError (friendly degradation upstream)");
  }

  // 5) Cooldown: after a 429, the provider is moved to the back of the chain.
  {
    const router = new ProviderRouter((id) =>
      id === "groq"
        ? stub("groq", { complete: () => { throw new RateLimitError("429", "groq"); } })
        : stub(id, { complete: () => `ok-${id}` })
    );
    const cfg = cfgWith(["groq", "cerebras"]);
    await router.runTask(cfg, "format", (p) => p.complete([])); // trips groq cooldown
    const chain = router.chainFor(cfg, "format");
    assert.strictEqual(chain[0], "cerebras", "fresh provider first");
    assert.strictEqual(chain[chain.length - 1], "groq", "cooled-down provider last");
    ok("cooldown moves a rate-limited provider to the back of the chain");
  }

  // 6) autoRoute=false → only the first provider is tried (manual, no failover).
  {
    const router = new ProviderRouter((id) =>
      id === "groq"
        ? stub("groq", { complete: () => { throw new RateLimitError("429", "groq"); } })
        : stub(id, { complete: () => `ok-${id}` })
    );
    const cfg = cfgWith(["groq", "cerebras"], {}, /*autoRoute*/ false);
    try {
      await router.runTask(cfg, "format", (p) => p.complete([]));
      assert.fail("expected the single-provider error to surface");
    } catch (e) {
      assert.ok(e instanceof RateLimitError, "no failover when autoRoute off");
    }
    ok("autoRoute=false tries only the first provider (no silent failover)");
  }

  // 7) Streaming pick + pre-first-token failover exclusion.
  {
    const router = new ProviderRouter((id) => stub(id, {}));
    const cfg = cfgWith(["cerebras", "gemini"]);
    const first = router.pickForStream(cfg, "ask");
    assert.strictEqual(first.providerId, "cerebras", "ask chain leads with cerebras");
    const next = router.pickForStream(cfg, "ask", ["cerebras"]);
    assert.strictEqual(next.providerId, "gemini", "excluding #1 yields #2 for stream retry");
    ok("pickForStream returns first viable, and next after exclusion");
  }

  console.log(`\n${passed} checks passed.`);
}

main().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});
