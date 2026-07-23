// Render a KnowledgeObject (or a degraded readable extract) into ONE markdown
// note: rich frontmatter + only the body sections that apply. Also the helper
// that inserts approved [[wikilinks]] into a "Related notes" section.

import type { ExtractedContent, KnowledgeObject } from "./types.ts";
import type { ChatConversation } from "./chat.ts";
import { renderTranscript } from "./structure.ts";

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function escapeYaml(s: string): string {
  const needsQuote = /[:#\[\]{}",&*?|<>=!%@`]/.test(s) || /^\s|\s$/.test(s);
  if (needsQuote) return `"${s.replace(/"/g, '\\"')}"`;
  return s;
}

function yamlList(items: string[]): string {
  if (!items.length) return " []";
  return "\n" + items.map((t) => `  - ${escapeYaml(t)}`).join("\n");
}

function hostOf(url?: string): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Frontmatter shared by structured + degraded notes. */
function frontmatter(
  ko: Pick<KnowledgeObject, "title" | "noteType" | "captureKind" | "tags">,
  content: ExtractedContent,
  captureType: string
): string {
  const tags = [...new Set(["clipping", content.url ? "web" : "capture", ...ko.tags])];
  const lines = [
    "---",
    `title: ${escapeYaml(ko.title)}`,
    content.url ? `source: ${content.url}` : "",
    `type: ${ko.noteType}`,
    `capture_kind: ${ko.captureKind}`,
    `capture_type: ${captureType}`,
    `captured: ${todayISO()}`,
    content.meta.author ? `author: ${escapeYaml(content.meta.author)}` : "",
    content.meta.site ? `site: ${escapeYaml(content.meta.site)}` : "",
    `tags:${yamlList(tags)}`,
    "---",
    "",
  ].filter((l) => l !== "");
  return lines.join("\n") + "\n";
}

/** The source-attribution line under the title. */
function sourceLine(content: ExtractedContent): string {
  if (content.url) {
    return `*Captured from [${hostOf(content.url)}](${content.url}) on ${todayISO()}.*\n\n`;
  }
  return `*Captured on ${todayISO()}.*\n\n`;
}

/**
 * Render a full structured Knowledge Object into markdown. Only sections with
 * content are emitted, in a stable order. Atomic notes are `### ` blocks so each
 * is individually searchable/embeddable and can be split out later.
 */
export function renderKnowledgeObject(
  ko: KnowledgeObject,
  content: ExtractedContent,
  captureType: string
): string {
  const out: string[] = [];
  out.push(frontmatter(ko, content, captureType));
  out.push(`# ${ko.title}\n\n`);
  out.push(sourceLine(content));

  if (ko.summary) out.push(`## Summary\n\n${ko.summary}\n\n`);

  if (ko.keyIdeas.length)
    out.push(`## Key ideas\n\n${ko.keyIdeas.map((k) => `- ${k}`).join("\n")}\n\n`);

  if (ko.quotes.length)
    out.push(`## Quotes\n\n${ko.quotes.map((q) => `> ${q.replace(/\n/g, "\n> ")}`).join("\n\n")}\n\n`);

  if (ko.code.length)
    out.push(
      `## Code\n\n${ko.code
        .map((c) => "```" + (c.language || "") + "\n" + c.content + "\n```")
        .join("\n\n")}\n\n`
    );

  if (ko.resources.length)
    out.push(
      `## Resources\n\n${ko.resources
        .map((r) => `- [${r.title || r.url}](${r.url})`)
        .join("\n")}\n\n`
    );

  if (ko.entities.length)
    out.push(`## Entities\n\n${ko.entities.map((e) => `- ${e}`).join("\n")}\n\n`);

  // Source-specific sections (Pricing, FAQ, Citations, Chapters…).
  for (const [heading, body] of Object.entries(ko.sourceSpecific)) {
    out.push(`## ${heading}\n\n${body}\n\n`);
  }

  if (ko.atomicNotes.length) {
    out.push(`## Atomic notes\n\n`);
    for (const a of ko.atomicNotes) {
      out.push(`### ${a.title || "Idea"}\n\n${a.body}\n\n`);
    }
  }

  return out.join("").replace(/\n{3,}$/g, "\n") + "";
}

/**
 * Render a DEGRADED note: no AI structuring available (keyless / quota). We save
 * the readable extract verbatim + a plain warning that structuring will fill in
 * later. This mirrors the V3.1 transcript-only pattern.
 */
export function renderDegraded(
  content: ExtractedContent,
  captureType: string
): string {
  const ko = {
    title: content.title,
    noteType: content.url ? ("web" as const) : ("note" as const),
    captureKind: content.siteKind,
    tags: [] as string[],
  };
  const parts: string[] = [];
  parts.push(frontmatter(ko, content, captureType));
  parts.push(`# ${content.title}\n\n`);
  parts.push(sourceLine(content));
  parts.push(
    `> **Saved as-is for now.** The AI structuring (summary, key ideas, atomic notes, links) was skipped — either no AI key is set up, or today's free AI limit was reached. The content below is fully saved and searchable, and the structure will fill in on the next sync.\n\n`
  );
  parts.push(`---\n\n`);
  parts.push(content.markdown + "\n");
  return parts.join("");
}

/**
 * Render a VISUAL-ONLY page (Whimsical/Figma/Miro, canvas apps, image-only
 * pages): a real web note with the preview image + description + an honest
 * callout that the boards are drawn on a canvas we can't read as text yet. No AI
 * structuring runs for these — `content.markdown` already holds the preview +
 * callout that extract.ts built, so we just wrap it with frontmatter + a title.
 */
export function renderVisualBoard(content: ExtractedContent, captureType: string): string {
  const ko = {
    title: content.title,
    noteType: "web" as const,
    captureKind: content.siteKind,
    tags: ["visual-board"],
  };
  const parts: string[] = [];
  parts.push(frontmatter(ko, content, captureType));
  parts.push(`# ${content.title}\n\n`);
  parts.push(sourceLine(content));
  // content.markdown = ![preview](url) + description + "> callout" + open-link.
  parts.push(content.markdown.trim() + "\n");
  return parts.join("");
}

// ---- Chat notes (V6 P2) ----------------------------------------------------

/** Frontmatter for a chat note: type:chat + provider + model. */
function chatFrontmatter(ko: KnowledgeObject, chat: ChatConversation, url?: string): string {
  const tags = [...new Set(["chat", "clipping", chat.provider, ...ko.tags])];
  const lines = [
    "---",
    `title: ${escapeYaml(ko.title)}`,
    url ? `source: ${url}` : "",
    "type: chat",
    `chat_provider: ${chat.provider}`,
    chat.model ? `chat_model: ${escapeYaml(chat.model)}` : "",
    `captured: ${todayISO()}`,
    `tags:${yamlList(tags)}`,
    "---",
    "",
  ].filter((l) => l !== "");
  return lines.join("\n") + "\n";
}

function chatSourceLine(chat: ChatConversation, url?: string): string {
  const prov = chat.provider.charAt(0).toUpperCase() + chat.provider.slice(1);
  if (url) return `*Imported from a shared ${prov} conversation on ${todayISO()}.* [Open original](${url})\n\n`;
  return `*Imported from a shared ${prov} conversation on ${todayISO()}.*\n\n`;
}

/**
 * Render a fully structured chat into ONE markdown note, in the plan's order:
 * Conversation → Summary → Questions asked → Key learnings → Code blocks →
 * Resources → Referenced topics → Atomic notes → Entities.
 */
export function renderChatNote(ko: KnowledgeObject, chat: ChatConversation, url?: string): string {
  const out: string[] = [];
  out.push(chatFrontmatter(ko, chat, url));
  out.push(`# ${ko.title}\n\n`);
  out.push(chatSourceLine(chat, url));

  if (chat.messages.length)
    out.push(`## Conversation\n\n${renderTranscript(chat.messages)}\n\n`);

  if (ko.summary) out.push(`## Summary\n\n${ko.summary}\n\n`);

  if (ko.questionsAsked && ko.questionsAsked.length)
    out.push(`## Questions asked\n\n${ko.questionsAsked.map((q) => `- ${q}`).join("\n")}\n\n`);

  if (ko.keyIdeas.length)
    out.push(`## Key learnings\n\n${ko.keyIdeas.map((k) => `- ${k}`).join("\n")}\n\n`);

  if (ko.code.length)
    out.push(
      `## Code blocks\n\n${ko.code
        .map((c) => "```" + (c.language || "") + "\n" + c.content + "\n```")
        .join("\n\n")}\n\n`
    );

  if (ko.resources.length)
    out.push(`## Resources\n\n${ko.resources.map((r) => `- [${r.title || r.url}](${r.url})`).join("\n")}\n\n`);

  if (ko.referencedTopics && ko.referencedTopics.length)
    out.push(`## Referenced topics\n\n${ko.referencedTopics.map((t) => `- ${t}`).join("\n")}\n\n`);

  if (ko.atomicNotes.length) {
    out.push(`## Atomic notes\n\n`);
    for (const a of ko.atomicNotes) out.push(`### ${a.title || "Idea"}\n\n${a.body}\n\n`);
  }

  if (ko.entities.length)
    out.push(`## Entities\n\n${ko.entities.map((e) => `- ${e}`).join("\n")}\n\n`);

  return out.join("").replace(/\n{3,}$/g, "\n");
}

/**
 * Degraded chat note: we have the transcript (structured parse worked) but AI
 * structuring was skipped, OR we only have readable page text. Save what we have
 * honestly with a fill-in-later warning.
 */
export function renderDegradedChat(chat: ChatConversation, url?: string): string {
  const prov = chat.provider.charAt(0).toUpperCase() + chat.provider.slice(1);
  const ko = { title: chat.title, noteType: "web" as const, captureKind: "chat" as const, tags: [] as string[] };
  const parts: string[] = [];
  parts.push(chatFrontmatter(ko as any, chat, url));
  parts.push(`# ${chat.title}\n\n`);
  parts.push(chatSourceLine(chat, url));
  parts.push(
    `> **Saved as-is for now.** The AI structuring (summary, questions, key learnings, atomic notes, links) was skipped — either no AI key is set up, or today's free AI limit was reached. The conversation below is fully saved and searchable, and the structure will fill in on the next sync.\n\n`
  );
  if (chat.messages.length) {
    parts.push(`## Conversation\n\n${renderTranscript(chat.messages)}\n`);
  } else if (chat.degradedText) {
    // No structured messages either — keep the readable page text verbatim.
    parts.push(`---\n\n${chat.degradedText}\n`);
  }
  return parts.join("");
}

/**
 * Insert (or extend) a "## Related notes" section with approved [[wikilinks]].
 * Title-based links so the graph picks them up. De-duplicates against links that
 * are already present. Returns the new full markdown.
 */
export function insertRelatedLinks(raw: string, titles: string[]): string {
  const clean = titles.map((t) => t.trim()).filter(Boolean);
  if (!clean.length) return raw;

  const heading = "## Related notes";
  const idx = raw.indexOf(heading);

  if (idx === -1) {
    // Append a fresh section at the end.
    const lines = clean.map((t) => `- [[${t}]]`).join("\n");
    const sep = raw.endsWith("\n") ? "" : "\n";
    return `${raw}${sep}\n${heading}\n\n${lines}\n`;
  }

  // Section exists → add only links not already present, before the next heading.
  const after = raw.slice(idx + heading.length);
  const nextHeading = after.search(/\n#{1,6}\s/);
  const sectionBody = nextHeading === -1 ? after : after.slice(0, nextHeading);
  const rest = nextHeading === -1 ? "" : after.slice(nextHeading);

  const existing = new Set(
    [...sectionBody.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1].split("|")[0].trim().toLowerCase())
  );
  const toAdd = clean.filter((t) => !existing.has(t.toLowerCase()));
  if (!toAdd.length) return raw;

  const trimmedBody = sectionBody.replace(/\s+$/g, "");
  const addition = toAdd.map((t) => `- [[${t}]]`).join("\n");
  const newBody = `${trimmedBody}\n${addition}\n`;
  return raw.slice(0, idx) + heading + newBody + (rest ? "\n" + rest.replace(/^\n+/, "") : "");
}
