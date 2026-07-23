// Structure an ExtractedContent into a KnowledgeObject via the router's
// "capture-structure" task (so V5 failover applies). Also builds the prompt
// (capture-type emphasis + site-type hints) and writes the KnowledgeObject to a
// single markdown note (rich frontmatter + only the sections that apply).

import type { Settings, NoteType, ProviderId } from "../../shared/types.ts";
import type { Provider } from "../providers.ts";
import type { ProviderRouter } from "../router.ts";
import type {
  CaptureKind,
  CaptureType,
  ExtractedContent,
  KnowledgeObject,
} from "./types.ts";
import type { ChatConversation } from "./chat.ts";

// Cap what we feed the model (cost + context limits). Readability bodies past
// this are rare; the cap only trims the tail sent to the model.
const STRUCTURE_INPUT_CAP = 24000;

/** Map a site kind → the note type the vault/graph understands (3 types today). */
export function noteTypeFor(kind: CaptureKind): NoteType {
  if (kind === "youtube") return "youtube";
  // Everything web-sourced is "web"; pure text pastes structure as "note".
  return "web";
}

/** Render chat messages into a clean role-tagged transcript (for the note body). */
export function renderTranscript(messages: { role: string; content: string }[]): string {
  const label = (r: string) =>
    r === "user" ? "You" : r === "assistant" ? "Assistant" : r === "system" ? "System" : r;
  return messages
    .map((m) => `**${label(m.role)}:**\n\n${m.content.trim()}`)
    .join("\n\n---\n\n");
}

// Per-capture-type emphasis appended to the structuring prompt. Reuses the
// V2.2 topic-scope spirit: tell the model what to foreground, never to invent.
const TYPE_EMPHASIS: Record<CaptureType, string> = {
  article:
    "Capture the WHOLE piece: a faithful summary, the key ideas, notable quotes, any code, and atomic notes for each distinct idea.",
  summary: "Focus on a tight, faithful SUMMARY. Keep keyIdeas short; quotes/code only if central.",
  "key-ideas":
    "Foreground the KEY IDEAS / LEARNINGS as a strong list, and turn each meaningful idea into an atomic note. Summary can be brief.",
  quotes:
    "Foreground the IMPORTANT QUOTES — pull the most quotable, verbatim lines. Keep other sections light.",
  technical:
    "Foreground TECHNICAL CONCEPTS: extract code blocks (with language tags), APIs, commands, definitions, and precise technical atomic notes.",
  faq:
    "Foreground a FAQ: extract question→answer pairs into the 'FAQ' source-specific section. Keep each answer faithful to the source.",
  pricing:
    "Foreground PRICING: extract plans, tiers, prices, and what each includes into the 'Pricing' source-specific section. Do not invent numbers.",
  selection:
    "Structure ONLY the selected text provided. Do not add anything beyond what the selection contains.",
};

// Light per-site-type hints. Generic fallback (article) always works.
const SITE_HINTS: Partial<Record<CaptureKind, string>> = {
  github:
    "This is a GitHub page (likely a README/repo). Emphasise what the project does, install/usage steps, and code blocks.",
  reddit: "This is a Reddit thread. Capture the original post and the substance of top comments.",
  x: "This is an X/Twitter thread. Capture the thread's argument in order; keep notable posts as quotes.",
  linkedin: "This is a LinkedIn post/article. Capture the core point and any takeaways.",
  product:
    "This is a product/pricing page. Capture what the product is, key features, and pricing into a 'Pricing' section.",
  paper:
    "This is an academic paper. Capture the abstract/summary, contributions, methods, and any DOI/citation into 'Citations'.",
  docs: "This is documentation. Capture concepts, code/commands, and options precisely.",
  blog: "This is a blog post. Capture the argument, key ideas, and quotable lines.",
};

const SYSTEM_RULES = [
  "You turn a captured source into a structured Knowledge Object for a personal, local knowledge base.",
  "Return STRICT JSON only — no prose, no code fences — matching this shape:",
  "{",
  '  "title": "string",',
  '  "summary": "2-5 sentence faithful summary",',
  '  "keyIdeas": ["..."],',
  '  "quotes": ["verbatim quote", "..."],',
  '  "code": [{ "language": "python", "content": "..." }],',
  '  "resources": [{ "title": "...", "url": "https://..." }],',
  '  "entities": ["Person or Org or Product or Concept", "..."],',
  '  "atomicNotes": [{ "title": "short idea title", "body": "1-3 sentences" }],',
  '  "tags": ["lowercase-hyphenated"],',
  '  "sourceSpecific": { "SectionName": "markdown content" }',
  "}",
  "",
  "RULES:",
  "- Be FAITHFUL to the source. Never invent facts, numbers, quotes, or code that are not present.",
  "- Include ONLY sections that genuinely apply; leave the rest as empty arrays / objects.",
  "- quotes must be verbatim from the source. code must be the source's actual code.",
  "- atomicNotes: one self-contained idea each, so they can be split out later. Aim for 2-8 when the content warrants it.",
  "- entities: real named people, organizations, products, technologies, or named concepts. At most 12, most important first.",
  "- tags: at most 6, lowercase-hyphenated, no leading #.",
  "- sourceSpecific keys are human-readable section titles (e.g. 'Pricing', 'FAQ', 'Citations', 'Chapters').",
  "- Keep the source's original language.",
];

/** Build the structuring messages for a piece of extracted content. */
export function buildStructureMessages(
  content: ExtractedContent,
  captureType: CaptureType
) {
  const emphasis = TYPE_EMPHASIS[captureType] || TYPE_EMPHASIS.article;
  const siteHint = SITE_HINTS[content.siteKind];
  const body = content.text.length > STRUCTURE_INPUT_CAP
    ? content.text.slice(0, STRUCTURE_INPUT_CAP)
    : content.text;
  const userParts = [
    `Capture type emphasis: ${emphasis}`,
    siteHint ? `Site hint: ${siteHint}` : "",
    content.url ? `Source URL: ${content.url}` : "",
    content.meta.author ? `Author: ${content.meta.author}` : "",
    `Title: ${content.title}`,
    "",
    "Source content:",
    "",
    body,
  ].filter(Boolean);
  return [
    { role: "system" as const, content: SYSTEM_RULES.join("\n") },
    { role: "user" as const, content: userParts.join("\n") },
  ];
}

function stripFences(s: string): string {
  return s
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/** Parse the model's JSON into a clean KnowledgeObject. Exported for unit tests. */
export function parseKnowledgeObject(
  raw: string,
  content: ExtractedContent
): KnowledgeObject {
  const cleaned = stripFences(raw);
  let data: any = {};
  try {
    data = JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        data = JSON.parse(m[0]);
      } catch {
        data = {};
      }
    }
  }
  const strArr = (v: any, cap = 30): string[] =>
    Array.isArray(v)
      ? v.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, cap)
      : [];

  const code = Array.isArray(data.code)
    ? data.code
        .map((c: any) => ({
          language: String(c?.language ?? "").trim(),
          content: String(c?.content ?? "").trim(),
        }))
        .filter((c: any) => c.content)
        .slice(0, 20)
    : [];

  const resources = Array.isArray(data.resources)
    ? data.resources
        .map((r: any) => ({
          title: String(r?.title ?? r?.url ?? "").trim(),
          url: String(r?.url ?? "").trim(),
        }))
        .filter((r: any) => r.url)
        .slice(0, 30)
    : [];

  const atomicNotes = Array.isArray(data.atomicNotes)
    ? data.atomicNotes
        .map((a: any) => ({
          title: String(a?.title ?? "").trim(),
          body: String(a?.body ?? "").trim(),
        }))
        .filter((a: any) => a.title || a.body)
        .slice(0, 12)
    : [];

  const sourceSpecific: Record<string, string> = {};
  if (data.sourceSpecific && typeof data.sourceSpecific === "object" && !Array.isArray(data.sourceSpecific)) {
    for (const [k, v] of Object.entries(data.sourceSpecific)) {
      const key = String(k).trim();
      const val = String(v ?? "").trim();
      if (key && val) sourceSpecific[key] = val;
    }
  }

  return {
    noteType: noteTypeFor(content.siteKind),
    captureKind: content.siteKind,
    title: String(data.title ?? content.title ?? "Capture").trim() || content.title,
    summary: String(data.summary ?? "").trim(),
    keyIdeas: strArr(data.keyIdeas),
    quotes: strArr(data.quotes, 20),
    code,
    resources,
    entities: strArr(data.entities, 12),
    atomicNotes,
    tags: strArr(data.tags, 6).map((t) => t.replace(/^#/, "").trim()).filter(Boolean),
    sourceSpecific,
  };
}

/**
 * Run the structuring pass through the router (failover applies). Throws
 * whatever the router throws (NoKeyError / RateLimit / Quota) so the pipeline
 * can degrade to a readable note. Returns the KnowledgeObject + which provider
 * answered (for the "via X" badge).
 */
export async function structure(
  cfg: Settings,
  router: ProviderRouter,
  content: ExtractedContent,
  captureType: CaptureType
): Promise<{ ko: KnowledgeObject; providerId: ProviderId }> {
  const messages = buildStructureMessages(content, captureType);
  const { result, providerId } = await router.runTask(cfg, "capture-structure", (p: Provider) =>
    p.complete(messages, { timeoutMs: 120000 })
  );
  return { ko: parseKnowledgeObject(result, content), providerId };
}

// ---- Chat structuring (V6 P2) ----------------------------------------------

// Cap the transcript we feed the model.
const CHAT_INPUT_CAP = 26000;

const CHAT_SYSTEM = [
  "You turn a shared AI-chat conversation into a structured Knowledge Object for a personal knowledge base.",
  "Return STRICT JSON only — no prose, no code fences — matching this shape:",
  "{",
  '  "title": "short descriptive title for the conversation",',
  '  "summary": "3-6 sentence faithful summary of what was discussed and concluded",',
  '  "questionsAsked": ["the user\'s questions, paraphrased faithfully, in order"],',
  '  "keyLearnings": ["the most important takeaways / answers / facts established"],',
  '  "code": [{ "language": "python", "content": "verbatim code from the assistant" }],',
  '  "resources": [{ "title": "...", "url": "https://..." }],',
  '  "referencedTopics": ["named topics, tools, concepts the conversation referenced"],',
  '  "entities": ["real people, orgs, products, technologies named"],',
  '  "atomicNotes": [{ "title": "short idea title", "body": "1-3 sentences" }],',
  '  "tags": ["lowercase-hyphenated"]',
  "}",
  "",
  "RULES:",
  "- Be FAITHFUL. Never invent facts, code, URLs, or questions not present in the conversation.",
  "- questionsAsked: the substance of what the USER asked; keep them concise.",
  "- keyLearnings: the substance of what was ANSWERED / established — the reusable knowledge.",
  "- code: verbatim from the assistant's messages, with a language tag when known.",
  "- atomicNotes: one self-contained idea each (2-8 when warranted), so they can be split out later.",
  "- entities/referencedTopics at most 12 each, most important first. tags at most 6, no leading #.",
  "- Keep the conversation's original language.",
].join("\n");

/** Build the chat-structuring messages from a reconstructed conversation. */
export function buildChatMessages(chat: ChatConversation) {
  const transcript = renderTranscript(chat.messages);
  const body = transcript.length > CHAT_INPUT_CAP ? transcript.slice(0, CHAT_INPUT_CAP) : transcript;
  const userParts = [
    `Provider: ${chat.provider}`,
    chat.model ? `Model: ${chat.model}` : "",
    `Title hint: ${chat.title}`,
    "",
    "Conversation transcript:",
    "",
    body,
  ].filter(Boolean);
  return [
    { role: "system" as const, content: CHAT_SYSTEM },
    { role: "user" as const, content: userParts.join("\n") },
  ];
}

/** Parse the chat-structuring JSON into a KnowledgeObject (chat sections filled). */
export function parseChatKnowledgeObject(raw: string, chat: ChatConversation): KnowledgeObject {
  const cleaned = stripFences(raw);
  let data: any = {};
  try {
    data = JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        data = JSON.parse(m[0]);
      } catch {
        data = {};
      }
    }
  }
  const strArr = (v: any, cap = 30): string[] =>
    Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, cap) : [];

  const code = Array.isArray(data.code)
    ? data.code
        .map((c: any) => ({ language: String(c?.language ?? "").trim(), content: String(c?.content ?? "").trim() }))
        .filter((c: any) => c.content)
        .slice(0, 20)
    : [];
  const resources = Array.isArray(data.resources)
    ? data.resources
        .map((r: any) => ({ title: String(r?.title ?? r?.url ?? "").trim(), url: String(r?.url ?? "").trim() }))
        .filter((r: any) => r.url)
        .slice(0, 30)
    : [];
  const atomicNotes = Array.isArray(data.atomicNotes)
    ? data.atomicNotes
        .map((a: any) => ({ title: String(a?.title ?? "").trim(), body: String(a?.body ?? "").trim() }))
        .filter((a: any) => a.title || a.body)
        .slice(0, 12)
    : [];

  return {
    noteType: "web",
    captureKind: "chat",
    title: String(data.title ?? chat.title ?? "Chat").trim() || chat.title,
    summary: String(data.summary ?? "").trim(),
    keyIdeas: strArr(data.keyLearnings),
    quotes: [],
    code,
    resources,
    entities: strArr(data.entities, 12),
    atomicNotes,
    tags: strArr(data.tags, 6).map((t) => t.replace(/^#/, "").trim()).filter(Boolean),
    sourceSpecific: {},
    questionsAsked: strArr(data.questionsAsked, 20),
    referencedTopics: strArr(data.referencedTopics, 12),
  };
}

/** Structure a reconstructed chat through the router ("capture-structure" task). */
export async function structureChat(
  cfg: Settings,
  router: ProviderRouter,
  chat: ChatConversation
): Promise<{ ko: KnowledgeObject; providerId: ProviderId }> {
  const messages = buildChatMessages(chat);
  const { result, providerId } = await router.runTask(cfg, "capture-structure", (p: Provider) =>
    p.complete(messages, { timeoutMs: 120000 })
  );
  return { ko: parseChatKnowledgeObject(result, chat), providerId };
}
