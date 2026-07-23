// Smart formatting for pasted text and transcripts.
//
// Takes messy input (a big paste, a raw transcript, or clipping body) and asks
// the active provider to add STRUCTURE only — never rewording the content.
// The prompt is deliberate about preserving wording verbatim so users can trust
// that "Format this?" tidies their text rather than paraphrasing it.

import type { ChatMessage, Provider } from "./providers.ts";

export type FormatKind = "paste" | "transcript" | "clipping";

// Chunk size for very long inputs. Each chunk is formatted independently and
// the results are concatenated. ~12k chars keeps well within model limits while
// preserving enough context for sensible heading choices.
const CHUNK_CHARS = 12000;

const BASE_RULES = [
  "You are a careful text formatter for a personal notes app.",
  "Your ONLY job is to improve the STRUCTURE and readability of the text you are given.",
  "",
  "STRICT RULES:",
  "- Preserve the author's wording VERBATIM. Do not rewrite, paraphrase, summarize, translate, shorten, or add new sentences. Keep the same language the text is written in.",
  "- You MAY add structure: Markdown headings (#, ##, ###), bullet or numbered lists where the text is clearly a list, > blockquotes for quoted passages, fenced code blocks with a language tag for code, and tables where tabular data appears.",
  "- You MAY fix obvious paragraph breaks, spacing, capitalisation of sentence starts, and punctuation — but never change the words themselves.",
  "- Do NOT invent a title unless the text obviously starts with one. Do not add commentary, notes, or explanations of what you did.",
  "- Do NOT wrap your entire answer in a code fence.",
  "- Output pure Markdown and nothing else.",
];

const KIND_RULES: Record<FormatKind, string[]> = {
  paste: [
    "This text was pasted in by the user. Break it into readable paragraphs and, where the content clearly lists or steps through things, use lists. Add headings only where the text has natural sections.",
  ],
  transcript: [
    "This is a spoken-word transcript. Organise it into topical sections using `## ` headings that describe what each part is about.",
    "If the text contains timestamps like [MM:SS] or [HH:MM:SS], KEEP them and place them next to the relevant heading, e.g. `## [02:15] Getting started`.",
    "Lightly remove pure filler (um, uh, you know, like) where it does not change meaning — but keep all substantive words verbatim.",
    "Group related sentences into paragraphs so the transcript reads naturally.",
  ],
  clipping: [
    "This is the readable body of a web article. Ensure headings use proper Markdown levels, lists are real Markdown lists, and quoted passages use blockquotes. Do not drop any content.",
  ],
};

/** Build the system + user messages for one chunk of formatting. */
export function buildFormatMessages(text: string, kind: FormatKind): ChatMessage[] {
  const rules = [...BASE_RULES, "", ...KIND_RULES[kind]].join("\n");
  return [
    { role: "system", content: rules },
    { role: "user", content: `Format the following text:\n\n${text}` },
  ];
}

/** Split long input on paragraph boundaries so no chunk exceeds CHUNK_CHARS. */
export function chunkForFormatting(text: string, maxChars = CHUNK_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const paras = text.split(/\n\s*\n/);
  const chunks: string[] = [];
  let buf = "";
  for (const p of paras) {
    // A single paragraph larger than the cap: flush and hard-split it.
    if (p.length > maxChars) {
      if (buf.trim()) {
        chunks.push(buf.trim());
        buf = "";
      }
      for (let i = 0; i < p.length; i += maxChars) chunks.push(p.slice(i, i + maxChars));
      continue;
    }
    if ((buf + "\n\n" + p).length > maxChars && buf.trim()) {
      chunks.push(buf.trim());
      buf = p;
    } else {
      buf += (buf ? "\n\n" : "") + p;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

/** Remove an accidental outer ``` fence the model may have added. */
function stripOuterFence(s: string): string {
  const trimmed = s.trim();
  const m = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return m ? m[1].trim() : trimmed;
}

/**
 * Format text via the given provider. Long inputs are chunked and concatenated.
 * Callers own NoKeyError handling (they build the provider) — here we assume a
 * ready provider and just run the completion(s).
 */
export async function formatText(
  provider: Provider,
  text: string,
  kind: FormatKind
): Promise<string> {
  const input = text.trim();
  if (!input) return "";
  const chunks = chunkForFormatting(input);
  const out: string[] = [];
  for (const chunk of chunks) {
    const result = await provider.complete(buildFormatMessages(chunk, kind));
    out.push(stripOuterFence(result));
  }
  return out.join("\n\n").trim();
}

// ---- Topic-scoped section extraction (web capture) ----

// Sentinel the model returns when the requested topic isn't in the page, so the
// caller can save the full page and add a warning instead.
export const NO_SECTION_MATCH = "__NO_MATCH__";

const EXTRACT_RULES = [
  "You extract a specific section from the readable body of a web page for a personal knowledge base.",
  "You are given the page's full Markdown and a topic or section the user wants.",
  "",
  "STRICT RULES:",
  "- Return ONLY the part(s) of the page that are about the requested topic/section. Drop everything else.",
  "- Reproduce the kept content VERBATIM. Do NOT rewrite, paraphrase, summarize, translate, shorten, or add sentences. Keep the original wording and the original Markdown headings for the kept part(s).",
  "- You may keep a heading and its content together, and you may include immediately relevant sub-sections.",
  "- Keep the same language the page is written in.",
  "- Do NOT wrap your answer in a code fence and do NOT add commentary about what you did.",
  `- If the page does not contain anything about the requested topic, reply with EXACTLY this and nothing else: ${NO_SECTION_MATCH}`,
];

/** Build messages for extracting a topic-scoped section from web markdown. */
export function buildExtractMessages(markdown: string, topic: string): ChatMessage[] {
  return [
    { role: "system", content: EXTRACT_RULES.join("\n") },
    {
      role: "user",
      content: `Topic / section the user wants: "${topic}"\n\nFull page Markdown:\n\n${markdown}`,
    },
  ];
}

/**
 * Extract only the topic-relevant section(s) from a web page's markdown,
 * verbatim. Returns `{ matched:false }` when the topic isn't present (caller
 * should keep the full page + warn). Very long pages are truncated to keep the
 * single extraction call within model limits.
 */
export async function extractSection(
  provider: Provider,
  markdown: string,
  topic: string
): Promise<{ matched: boolean; markdown: string }> {
  const input = markdown.trim();
  const t = topic.trim();
  if (!input || !t) return { matched: false, markdown: "" };
  // Keep the extraction to a single call: cap the input so we stay within
  // context limits (Readability bodies past this are rare; the cap only trims
  // the tail we pass to the model, never the saved full page on no-match).
  const capped = input.length > 60000 ? input.slice(0, 60000) : input;
  // Large verbatim extractions can run well past the default 60s ceiling, so
  // give this call the same generous budget as the video-understanding path.
  const raw = await provider.complete(buildExtractMessages(capped, t), { timeoutMs: 120000 });
  const cleaned = stripOuterFence(raw).trim();
  if (!cleaned || cleaned === NO_SECTION_MATCH || cleaned.includes(NO_SECTION_MATCH)) {
    return { matched: false, markdown: "" };
  }
  return { matched: true, markdown: cleaned };
}
