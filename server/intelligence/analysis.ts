// V7 Intelligence — analysis.ts
//
// analyze(kind, target, cfg) where kind ∈ gaps | contradictions | compare |
// learning-path. Each retrieves focused context from the vault (semantic search
// when embeddings exist, lexical + direct note reads otherwise), builds a
// kind-specific prompt, and runs the router's "analyze" task → structured JSON.
//
//   • gaps            — target = a topic/cluster → what's missing / to explore
//   • contradictions  — target = a topic or note id → notes that disagree
//   • compare         — target = 2+ note ids or topics → structured diff
//   • learning-path   — target = a goal string → ordered existing notes + gaps
//
// Throws NoKeyError when AI is off (route degrades to a friendly message). The
// retrieval step is keyless-safe; only the final runTask needs a provider.

import type { Settings } from "../../shared/types.ts";
import type { VaultStore } from "../vault.ts";
import type { EmbeddingEngine } from "../embeddings.ts";
import type { ProviderRouter } from "../router.ts";
import { NoKeyError } from "../providers.ts";
import { parseJsonReply } from "./shared.ts";

export type AnalysisKind = "gaps" | "contradictions" | "compare" | "learning-path";

export interface AnalysisDeps {
  store: VaultStore;
  embeddings: EmbeddingEngine;
  router: ProviderRouter;
}

export interface AnalysisResult {
  kind: AnalysisKind;
  target: string | string[];
  /** Kind-specific structured payload (see prompts below). */
  data: any;
  /** Note ids used as context, so the UI can link them. */
  contextNotes: { id: string; title: string }[];
  via?: string;
}

interface ContextNote {
  id: string;
  title: string;
  excerpt: string;
}

const EXCERPT = 1200;

/** Read a note's title + excerpt for context. */
function readNote(store: VaultStore, id: string): ContextNote | null {
  const full = store.get(id);
  if (!full) return null;
  return { id, title: full.title, excerpt: (full.body || "").replace(/\s+/g, " ").trim().slice(0, EXCERPT) };
}

/** Retrieve up to `k` context notes relevant to a query. Semantic when possible,
 *  lexical fallback otherwise — both keyless-safe (embedQuery needs a key, so we
 *  guard it and fall back). */
async function retrieve(
  query: string,
  cfg: Settings,
  deps: AnalysisDeps,
  k = 8
): Promise<ContextNote[]> {
  const { store, embeddings } = deps;
  const ids: string[] = [];
  // Semantic retrieval (best) — only if embeddings exist AND we can embed the
  // query. Any failure quietly falls through to lexical.
  if (embeddings.hasEmbeddings) {
    try {
      const qv = await embeddings.embedQuery(cfg, query);
      if (qv.length) {
        for (const hit of embeddings.semanticSearch(qv, k, 0.3)) ids.push(hit.id);
      }
    } catch {
      /* keyless / quota — fall back to lexical */
    }
  }
  // Lexical fill (also the sole path when keyless).
  if (ids.length < k) {
    for (const hit of store.lexicalSearch(query, k * 2)) {
      if (!ids.includes(hit.id)) ids.push(hit.id);
      if (ids.length >= k) break;
    }
  }
  const out: ContextNote[] = [];
  for (const id of ids.slice(0, k)) {
    const n = readNote(store, id);
    if (n) out.push(n);
  }
  return out;
}

function contextBlock(notes: ContextNote[]): string {
  return notes.map((n) => `### (${n.id}) ${n.title}\n${n.excerpt}`).join("\n\n");
}

const SYSTEM: Record<AnalysisKind, string> = {
  gaps:
    "You analyze a person's notes on a topic to find KNOWLEDGE GAPS. Reply ONLY with JSON: " +
    '{"summary":"one sentence on current coverage","gaps":[{"gap":"what is missing","why":"why it matters"}],' +
    '"suggestions":["a concrete next note or question to explore"]}. Base gaps on what the notes do NOT cover. Do not invent facts about the notes.',
  contradictions:
    "You compare a person's notes to find CONTRADICTIONS — places where notes disagree or state opposing things. " +
    'Reply ONLY with JSON: {"summary":"one sentence","contradictions":[{"claimA":"..","noteA":"<id>","claimB":"..","noteB":"<id>","note":"how they conflict"}]}. ' +
    "Only report real disagreements grounded in the given notes; if there are none, return an empty contradictions array.",
  compare:
    "You produce a structured COMPARISON of two or more notes/topics. Reply ONLY with JSON: " +
    '{"summary":"one sentence","dimensions":[{"dimension":"aspect compared","items":[{"subject":"which note/topic","value":"its stance/detail"}]}],' +
    '"similarities":[".."],"differences":[".."]}. Ground every point in the provided notes.',
  "learning-path":
    "You design a LEARNING PATH toward a goal using the person's EXISTING notes first, then flag gaps to fill externally. " +
    'Reply ONLY with JSON: {"goal":"restated goal","steps":[{"step":"what to learn/do","noteId":"<existing note id or empty>","external":false}],' +
    '"externalGaps":["topics not covered by existing notes to seek out"]}. Order steps from foundational to advanced. Use note ids exactly as given.',
};

/** The retrieval query + human target label for each kind. */
function planQueries(kind: AnalysisKind, target: string | string[]): { queries: string[]; label: string } {
  if (Array.isArray(target)) {
    return { queries: target.map(String), label: target.join(" vs ") };
  }
  const t = String(target);
  return { queries: [t], label: t };
}

/**
 * Run an analysis. `target` is a topic/goal string, a single note id, or (for
 * compare) an array of 2+ note ids/topics. Throws NoKeyError if AI is off.
 */
export async function analyze(
  kind: AnalysisKind,
  target: string | string[],
  cfg: Settings,
  deps: AnalysisDeps
): Promise<AnalysisResult> {
  const { store, router } = deps;
  if (kind === "compare" && (!Array.isArray(target) || target.length < 2)) {
    throw new Error("Compare needs at least two notes or topics.");
  }
  const { queries, label } = planQueries(kind, target);

  // Gather context. If a query is an exact note id, read it directly; otherwise
  // retrieve relevant notes. For compare, keep each subject's context labeled.
  const context: ContextNote[] = [];
  const seen = new Set<string>();
  const push = (n: ContextNote | null) => {
    if (n && !seen.has(n.id)) {
      seen.add(n.id);
      context.push(n);
    }
  };
  for (const q of queries) {
    if (store.getMeta(q)) {
      push(readNote(store, q));
      // Also pull a couple of neighbours for richer context.
      for (const n of await retrieve(store.getMeta(q)!.title, cfg, deps, 3)) push(n);
    } else {
      for (const n of await retrieve(q, cfg, deps, kind === "compare" ? 4 : 8)) push(n);
    }
  }

  if (!context.length) {
    // Nothing to analyze — surface a clear (non-AI) result rather than calling
    // the model with empty context.
    return {
      kind,
      target,
      data: { summary: "No related notes were found to analyze.", empty: true },
      contextNotes: [],
    };
  }

  const userPrompt =
    `Target: ${label}\n\n` +
    (kind === "learning-path" ? `Goal: ${label}\n\n` : "") +
    `Relevant notes:\n\n${contextBlock(context)}`;

  const { result, providerId } = await router.runTask(cfg, "analyze", (p) =>
    p.complete(
      [
        { role: "system", content: SYSTEM[kind] },
        { role: "user", content: userPrompt },
      ],
      { timeoutMs: 90_000 }
    )
  );

  const data = parseJsonReply(result);
  return {
    kind,
    target,
    data,
    contextNotes: context.map((c) => ({ id: c.id, title: c.title })),
    via: providerId,
  };
}

export { NoKeyError };
