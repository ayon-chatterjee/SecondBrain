// Chat Import — the ⭐ differentiator. Given a PUBLIC AI-chat share URL, fetch
// the page server-side and reconstruct the conversation as
// `{ provider, title, messages:[{role,content}], model? }`.
//
// Strategy (per provider, defensive + small):
//   1. STRUCTURED parse — many share pages embed the conversation as JSON in the
//      HTML (Next.js `__NEXT_DATA__`, a `<script>` state blob, etc.). We try the
//      provider-specific shape first; it's exact and quota-free.
//   2. AI RECONSTRUCTION fallback — strip the page to readable text (Readability)
//      and ask the router ("chat-reconstruct") to turn it into messages JSON.
//   3. Honest failure — private / login-walled / expired / 404 pages carry
//      provider-specific markers; we detect them and throw a friendly
//      ProviderError instead of saving noise.

import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import { ProviderError } from "../providers.ts";
import type { Provider } from "../providers.ts";
import type { ProviderRouter } from "../router.ts";
import type { Settings } from "../../shared/types.ts";

export type ChatProvider =
  | "chatgpt"
  | "claude"
  | "gemini"
  | "perplexity"
  | "grok"
  | "deepseek";

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface ChatConversation {
  provider: ChatProvider;
  title: string;
  messages: ChatMessage[];
  model?: string;
  /** True when we had to fall back to AI reconstruction (structured parse missed). */
  reconstructed: boolean;
  /** True when neither structured nor AI parse worked and we kept readable text. */
  degradedText?: string;
}

const PRETTY: Record<ChatProvider, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  perplexity: "Perplexity",
  grok: "Grok",
  deepseek: "DeepSeek",
};

/** Human-readable provider label ("ChatGPT", "Claude", …). */
export function chatProviderLabel(p: ChatProvider): string {
  return PRETTY[p];
}

function host(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}
function pathOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Detect whether a URL is a public AI-chat share link, and which provider.
 * Returns null for anything that isn't a recognised share URL (so the caller
 * can fall through to the normal web-clip path).
 */
export function detectChatProvider(url: string): ChatProvider | null {
  const h = host(url);
  const p = pathOf(url);
  const search = (() => {
    try {
      return new URL(url).search.toLowerCase();
    } catch {
      return "";
    }
  })();

  // ChatGPT — chat.openai.com/share/*, chatgpt.com/share/*
  if ((h === "chat.openai.com" || h === "chatgpt.com") && p.startsWith("/share/")) return "chatgpt";
  // Claude — claude.ai/share/*
  if (h === "claude.ai" && p.startsWith("/share/")) return "claude";
  // Gemini — gemini.google.com/share/*, g.co/gemini/share/*
  if (h === "gemini.google.com" && p.startsWith("/share/")) return "gemini";
  if (h === "g.co" && p.startsWith("/gemini/share/")) return "gemini";
  // Perplexity — perplexity.ai/search/*
  if (h === "perplexity.ai" && p.startsWith("/search/")) return "perplexity";
  // Grok — grok.com/share/*, x.com/i/grok?…
  if (h === "grok.com" && p.startsWith("/share")) return "grok";
  if ((h === "x.com" || h === "twitter.com") && p.startsWith("/i/grok") && /(^|[?&])(conversation|c)=/.test(search))
    return "grok";
  if ((h === "x.com" || h === "twitter.com") && p.startsWith("/i/grok")) return "grok";
  // DeepSeek — chat.deepseek.com/share/*
  if (h === "chat.deepseek.com" && p.startsWith("/share/")) return "deepseek";

  return null;
}

/** True if the URL is any recognised chat share link. */
export function isChatShareUrl(url: string): boolean {
  return detectChatProvider(url) !== null;
}

// ---- Fetch ------------------------------------------------------------------

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

/** Injectable fetch (tests supply fixtures; production uses global fetch). */
export type FetchImpl = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const realFetch: FetchImpl = (url) =>
  fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
    redirect: "follow",
  });

async function fetchPage(url: string, fetchImpl: FetchImpl): Promise<string> {
  let res: { ok: boolean; status: number; text(): Promise<string> };
  try {
    res = await fetchImpl(url);
  } catch (e) {
    throw new ProviderError(
      `Couldn't reach that share link (${e instanceof Error ? e.message : "network error"}). Check the address and your connection.`
    );
  }
  if (res.status === 404 || res.status === 410) {
    throw new ProviderError(
      "That shared chat couldn't be found — it may have been deleted, expired, or the link is wrong."
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new ProviderError(
      "That shared chat is private — it needs a login to view, so it can't be imported. Make sure the conversation is shared publicly."
    );
  }
  if (!res.ok) {
    throw new ProviderError(`The share page returned an error (HTTP ${res.status}). Try again in a moment.`);
  }
  return res.text();
}

// ---- "Not found / private" marker detection ---------------------------------

// Provider "expired / not found / login" markers we can spot in the HTML even
// when the server returns 200. Kept broad but conservative.
const NOT_FOUND_MARKERS = [
  "conversation not found",
  "this shared chat was not found",
  "shared conversation not found",
  "unable to load conversation",
  "this link is no longer available",
  "this share link has expired",
  "no longer available",
  "page not found",
  "sign in to continue",
  "log in to view",
  "you need to sign in",
  "content is not available",
];

function looksPrivateOrGone(text: string): boolean {
  const t = text.toLowerCase();
  return NOT_FOUND_MARKERS.some((m) => t.includes(m));
}

// ---- Structured parsers -----------------------------------------------------

/** Pull every `<script>` JSON blob out of the HTML (id-tagged or inline JSON). */
function extractScriptJson(doc: Document): any[] {
  const blobs: any[] = [];
  const scripts = [...doc.querySelectorAll("script")];
  for (const s of scripts) {
    const type = (s.getAttribute("type") || "").toLowerCase();
    const raw = s.textContent || "";
    if (!raw.trim()) continue;
    // Only attempt JSON for application/json or __NEXT_DATA__-style blobs, or
    // any script whose trimmed body starts with { or [ (state blobs).
    const looksJson =
      type.includes("json") ||
      s.id === "__NEXT_DATA__" ||
      /^[\[{]/.test(raw.trim());
    if (!looksJson) continue;
    try {
      blobs.push(JSON.parse(raw.trim()));
    } catch {
      /* not clean JSON — skip */
    }
  }
  return blobs;
}

const ROLE_MAP: Record<string, ChatMessage["role"]> = {
  user: "user",
  human: "user",
  assistant: "assistant",
  model: "assistant",
  ai: "assistant",
  bot: "assistant",
  system: "system",
  tool: "system",
};

function normRole(r: unknown): ChatMessage["role"] | null {
  const key = String(r ?? "").trim().toLowerCase();
  return ROLE_MAP[key] ?? null;
}

/**
 * Deep-scan an arbitrary parsed JSON blob for a conversation: any array of
 * objects that each carry a recognisable role + text content. Providers vary
 * wildly in shape, so instead of encoding every schema we walk the tree and
 * collect the LONGEST plausible message list. Defensive by design.
 */
function harvestMessages(root: any): ChatMessage[] {
  let best: ChatMessage[] = [];

  // Pull display text out of a "content" value in any of the common shapes.
  const contentText = (c: any): string => {
    if (typeof c === "string") return c;
    if (!c || typeof c !== "object") return "";
    // ChatGPT: content = { content_type:'text', parts:[...] }
    if (Array.isArray(c.parts)) {
      return c.parts.map((x: any) => (typeof x === "string" ? x : x?.text || "")).filter(Boolean).join("\n");
    }
    // Claude/Anthropic: content = [{type:'text', text:'...'}]
    if (Array.isArray(c)) {
      return c.map((x: any) => (typeof x === "string" ? x : x?.text || "")).filter(Boolean).join("\n");
    }
    if (typeof c.text === "string") return c.text;
    return "";
  };

  const textOf = (node: any): string => {
    if (typeof node === "string") return node;
    if (!node || typeof node !== "object") return "";
    if (typeof node.text === "string") return node.text;
    if (typeof node.content === "string") return node.content;
    if (node.content !== undefined) {
      const t = contentText(node.content);
      if (t) return t;
    }
    if (node.parts !== undefined) {
      const t = contentText(node);
      if (t) return t;
    }
    return "";
  };

  const roleOf = (node: any): ChatMessage["role"] | null => {
    if (!node || typeof node !== "object") return null;
    return (
      normRole(node.role) ??
      normRole(node.author?.role) ??
      normRole(node.author) ??
      normRole(node.sender) ??
      normRole(node.type)
    );
  };

  // A message node is any object that carries BOTH a recognisable role and text.
  const asMessage = (item: any): ChatMessage | null => {
    const wrapper = item?.message ?? item;
    const role = roleOf(wrapper);
    if (!role) return null;
    const content = textOf(wrapper).trim();
    if (!content) return null;
    return { role, content };
  };

  // (a) Prefer a contiguous ARRAY of messages (order is authoritative there).
  const visit = (node: any, depth: number) => {
    if (!node || depth > 12) return;
    if (Array.isArray(node)) {
      const msgs: ChatMessage[] = [];
      for (const item of node) {
        const m = asMessage(item);
        if (m) msgs.push(m);
      }
      if (msgs.length >= 2 && msgs.length > best.length) best = msgs;
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const v of Object.values(node)) visit(v, depth + 1);
    }
  };
  visit(root, 0);

  // (b) Fallback: scattered message nodes (e.g. ChatGPT's id-keyed `mapping`
  // object). Collect every message node in document (object-key) order.
  if (best.length < 2) {
    const scattered: ChatMessage[] = [];
    const collect = (node: any, depth: number) => {
      if (!node || typeof node !== "object" || depth > 14) return;
      const m = asMessage(node);
      if (m) {
        // This node IS a message — record it and don't descend (avoids
        // double-counting the inner `.message` wrapper).
        scattered.push(m);
        return;
      }
      for (const v of Object.values(node)) collect(v, depth + 1);
    };
    collect(root, 0);
    if (scattered.length > best.length) best = scattered;
  }
  return best;
}

/** Try to read a title out of the page (og:title, <title>, common keys). */
function structuredTitle(doc: Document, blobs: any[], provider: ChatProvider): string {
  const og = doc.querySelector('meta[property="og:title"]')?.getAttribute("content");
  const t = (og || doc.title || "").trim();
  // Trim provider-name suffixes ("… - ChatGPT", "… | Perplexity").
  const cleaned = t.replace(/\s*[-|–]\s*(chatgpt|claude|gemini|perplexity|grok|deepseek).*$/i, "").trim();
  if (cleaned && cleaned.toLowerCase() !== "share" && cleaned.length > 1) return cleaned;
  // Fall back to a title key in a blob.
  for (const b of blobs) {
    const found = findTitle(b, 0);
    if (found) return found;
  }
  return `${PRETTY[provider]} conversation`;
}

function findTitle(node: any, depth: number): string {
  if (!node || depth > 8 || typeof node !== "object") return "";
  if (typeof node.title === "string" && node.title.trim() && node.title.trim().toLowerCase() !== "share")
    return node.title.trim();
  for (const v of Object.values(node)) {
    const found = findTitle(v, depth + 1);
    if (found) return found;
  }
  return "";
}

/**
 * Structured parse: try to reconstruct the conversation purely from embedded
 * JSON. Returns null when nothing plausible is found (→ AI fallback).
 */
function parseStructured(html: string, url: string, provider: ChatProvider): ChatConversation | null {
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;
  const blobs = extractScriptJson(doc);
  if (!blobs.length) return null;

  let messages: ChatMessage[] = [];
  for (const b of blobs) {
    const found = harvestMessages(b);
    if (found.length > messages.length) messages = found;
  }
  if (messages.length < 2) return null;

  // Collapse consecutive same-role messages (ChatGPT threads sometimes split).
  const merged: ChatMessage[] = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += "\n\n" + m.content;
    else merged.push({ ...m });
  }

  const model = findModel(blobs);
  return {
    provider,
    title: structuredTitle(doc, blobs, provider),
    messages: merged,
    model,
    reconstructed: false,
  };
}

function findModel(blobs: any[]): string | undefined {
  const KEYS = ["model", "model_slug", "modelSlug", "default_model_slug"];
  const walk = (node: any, depth: number): string | undefined => {
    if (!node || depth > 8 || typeof node !== "object") return undefined;
    for (const k of KEYS) {
      const v = (node as any)[k];
      if (typeof v === "string" && v.trim() && v.length < 60) return v.trim();
    }
    for (const v of Object.values(node)) {
      const found = walk(v, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  for (const b of blobs) {
    const found = walk(b, 0);
    if (found) return found;
  }
  return undefined;
}

// ---- AI reconstruction fallback --------------------------------------------

const RECONSTRUCT_INPUT_CAP = 28000;

function readablePageText(html: string, url: string): { title: string; text: string } {
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;
  const title = (doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || doc.title || "").trim();
  let text = "";
  try {
    const article = new Readability(doc).parse();
    if (article?.textContent) text = article.textContent.trim();
  } catch {
    /* Readability can throw on odd DOMs */
  }
  if (!text || text.length < 40) {
    text = (doc.body?.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  }
  return { title, text };
}

const RECONSTRUCT_SYSTEM = [
  "You are given the readable text of a PUBLIC shared AI-chat conversation page.",
  "Reconstruct the conversation as STRICT JSON only — no prose, no code fences — matching:",
  '{ "title": "short conversation title", "messages": [ { "role": "user"|"assistant", "content": "..." } ] }',
  "",
  "RULES:",
  "- Split the page into alternating user turns and assistant turns as faithfully as possible.",
  "- Preserve the assistant's answers verbatim, including any code (keep it inside the content string).",
  "- Do NOT invent turns, questions, or answers that aren't in the text.",
  "- role is exactly 'user' or 'assistant'. Order the messages as they occurred.",
  "- If you truly cannot find a conversation, return { \"title\": \"\", \"messages\": [] }.",
].join("\n");

function parseReconstructed(raw: string): { title: string; messages: ChatMessage[] } {
  let s = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let data: any = {};
  try {
    data = JSON.parse(s);
  } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        data = JSON.parse(m[0]);
      } catch {
        data = {};
      }
    }
  }
  const messages: ChatMessage[] = Array.isArray(data.messages)
    ? data.messages
        .map((m: any) => ({ role: normRole(m?.role) ?? "assistant", content: String(m?.content ?? "").trim() }))
        .filter((m: ChatMessage) => m.content)
    : [];
  return { title: String(data.title ?? "").trim(), messages };
}

// ---- Public entry -----------------------------------------------------------

export interface FetchChatDeps {
  cfg: Settings;
  router: ProviderRouter;
  /** When false (keyless / quota), skip the AI fallback entirely. */
  aiAvailable: boolean;
  /** Override the page fetcher (tests inject fixtures). Defaults to real fetch. */
  fetchImpl?: FetchImpl;
  /** Already-rendered page from the browser extension. For the user's OWN chats
   *  (chatgpt.com/claude.ai/… — login/JS-gated) a server fetch can't see the
   *  conversation, so the extension captures the rendered DOM and passes it here;
   *  we structure it WITHOUT re-fetching. `html` preferred; `content` = plain text. */
  suppliedHtml?: string;
  suppliedContent?: string;
}

/**
 * Import a public chat share URL into a ChatConversation.
 *  - structured parse first (quota-free, exact),
 *  - AI reconstruction when structure fails AND AI is available,
 *  - degraded readable-text result when structure fails and AI is unavailable,
 *  - friendly ProviderError for private / expired / 404 links.
 */
export async function fetchChat(url: string, deps: FetchChatDeps): Promise<ChatConversation> {
  const provider = detectChatProvider(url);
  if (!provider) {
    throw new ProviderError("That doesn't look like a supported AI-chat share link.");
  }

  // The browser extension runs INSIDE the logged-in, fully-rendered page, so it
  // can read the actual conversation DOM that a server-side fetch (login/JS-gated)
  // never sees. When it supplies html/content, use THAT and skip the fetch.
  const suppliedHtml = deps.suppliedHtml?.trim();
  const suppliedContent = deps.suppliedContent?.trim();
  const html = suppliedHtml
    ? suppliedHtml
    : suppliedContent
    ? ""
    : await fetchPage(url, deps.fetchImpl ?? realFetch);

  // 1) Structured parse (only meaningful when we have HTML to parse).
  if (html) {
    const structured = parseStructured(html, url, provider);
    if (structured && structured.messages.length >= 2) return structured;
  }

  // Only now, if structure yielded nothing, decide between "private/gone" and
  // "just not structured". A private/expired page has no conversation AND a
  // marker; a live-but-unstructured page has readable text but no marker.
  const readable = html
    ? readablePageText(html, url)
    : { title: `${PRETTY[provider]} conversation`, text: suppliedContent || "" };
  if (looksPrivateOrGone(readable.text.slice(0, 4000)) && readable.text.length < 1500) {
    throw new ProviderError(
      "That shared chat couldn't be read — it may be private, expired, or need a login. Make sure it's shared publicly."
    );
  }

  // 2) AI reconstruction fallback.
  if (deps.aiAvailable) {
    try {
      const body =
        readable.text.length > RECONSTRUCT_INPUT_CAP ? readable.text.slice(0, RECONSTRUCT_INPUT_CAP) : readable.text;
      const messages = [
        { role: "system" as const, content: RECONSTRUCT_SYSTEM },
        { role: "user" as const, content: `Page title: ${readable.title}\n\nPage text:\n\n${body}` },
      ];
      const { result } = await deps.router.runTask(deps.cfg, "chat-reconstruct", (p: Provider) =>
        p.complete(messages, { timeoutMs: 120000 })
      );
      const parsed = parseReconstructed(result);
      if (parsed.messages.length >= 2) {
        return {
          provider,
          title: parsed.title || readable.title || `${PRETTY[provider]} conversation`,
          messages: parsed.messages,
          reconstructed: true,
        };
      }
    } catch (e) {
      // Re-throw quota/no-key so the pipeline can degrade; swallow parse issues.
      if (e instanceof ProviderError) throw e;
      // Fall through to degraded text.
    }
  }

  // 3) Degraded — no structure, AI unavailable or unhelpful. Keep readable text.
  if (readable.text && readable.text.length > 40) {
    return {
      provider,
      title: readable.title || `${PRETTY[provider]} conversation`,
      messages: [],
      reconstructed: false,
      degradedText: readable.text,
    };
  }

  throw new ProviderError(
    "That shared chat couldn't be read — it may be private, expired, or need a login. Make sure it's shared publicly."
  );
}
