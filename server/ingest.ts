import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import TurndownService from "turndown";
import type { Settings, NoteType, ProviderId } from "../shared/types.ts";
import { NoKeyError, ProviderError, type YouTubeScope } from "./providers.ts";
import type { ProviderRouter } from "./router.ts";
import { usableProviders } from "./config.ts";
import { formatText, extractSection } from "./format.ts";
import { countWords } from "./markdown.ts";
import { isQuotaError } from "./quota.ts";
import { providerLabel } from "./providerMeta.ts";
import {
  fetchTranscript,
  segmentsToMarkdown,
  segmentsToPlainText,
  type TranscriptResult,
} from "./transcripts.ts";
import type { EmbeddingEngine } from "./embeddings.ts";
import type { VaultStore } from "./vault.ts";
import { sanitizeFilename } from "./vault.ts";

// Skip the AI structure pass on very long articles — it's slow, costs tokens,
// and Readability output is usually already well-structured for big pieces.
const FORMAT_WORD_LIMIT = 30000;

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
turndown.remove(["script", "style", "noscript", "iframe", "form"]);

export interface IngestOutcome {
  id: string; // "" when output === "content" (nothing written to disk)
  title: string;
  type: NoteType;
  warnings: string[];
  markdown?: string; // full note markdown, returned when output === "content"
}

/** How to deliver the ingest: a saved Clippings note (default) or raw markdown. */
export type IngestOutput = "note" | "content";

export interface IngestOptions {
  scope?: string; // free-text: a time range (YouTube only) or a topic
  output?: IngestOutput;
  /** Folder to save the note into (default "Clippings"). */
  folder?: string;
}

// ---- Scope parsing --------------------------------------------------------

export type ParsedScope =
  | { kind: "time"; startSec: number; endSec?: number; label: string }
  | { kind: "topic"; topic: string }
  | { kind: "none" };

// A single timestamp: H:MM:SS, MM:SS, M:SS, or a bare seconds form like "90s".
const TS = String.raw`(?:\d{1,2}:\d{2}:\d{2}|\d{1,2}:\d{2}|\d+\s*s(?:ec(?:onds)?)?)`;

/** Turn one timestamp token (e.g. "2:15", "1:02:03", "90s") into whole seconds. */
export function timestampToSeconds(tokenRaw: string): number | null {
  const token = tokenRaw.trim().toLowerCase();
  const secMatch = token.match(/^(\d+)\s*s(?:ec(?:onds)?)?$/);
  if (secMatch) return Number(secMatch[1]);
  const parts = token.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

/**
 * Parse free-text scope. If it contains one or two timestamps → a time range
 * (single timestamp = start-only). Anything else → a topic. Empty → none.
 * `forYouTube` gates time ranges: for web, any non-empty scope is topic text.
 */
export function parseScope(scopeRaw: string | undefined, forYouTube: boolean): ParsedScope {
  const scope = (scopeRaw || "").trim();
  if (!scope) return { kind: "none" };

  if (forYouTube) {
    // Look for a "start to end" pair first, then a single timestamp.
    const pair = scope.match(new RegExp(`(${TS})\\s*(?:-|–|—|to|until|through|…|\\.\\.)\\s*(${TS})`, "i"));
    if (pair) {
      const a = timestampToSeconds(pair[1]);
      const b = timestampToSeconds(pair[2]);
      if (a !== null && b !== null) {
        const startSec = Math.min(a, b);
        const endSec = Math.max(a, b);
        return { kind: "time", startSec, endSec, label: `${fmtTime(startSec)}–${fmtTime(endSec)}` };
      }
    }
    const single = scope.match(new RegExp(`(${TS})`, "i"));
    // Only treat a single timestamp as a time scope if the text is essentially
    // just that timestamp (± words like "from"/"after") — not a topic that
    // happens to contain a number-colon-number.
    if (single) {
      const withoutTs = scope.replace(single[1], "").replace(/\b(from|after|start(?:ing)?(?: at)?|at)\b/gi, "").trim();
      if (withoutTs.length === 0) {
        const a = timestampToSeconds(single[1]);
        if (a !== null) return { kind: "time", startSec: a, label: `from ${fmtTime(a)}` };
      }
    }
  }

  return { kind: "topic", topic: scope };
}

const YT_RE = /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/)/i;

export function isYouTube(url: string): boolean {
  return YT_RE.test(url);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function yamlList(items: string[]): string {
  if (!items.length) return "[]";
  return "\n" + items.map((t) => `  - ${t}`).join("\n");
}

/** AI "related notes" section — a list of [[wikilinks]] to similar notes. */
function relatedSection(related: { title: string; score: number }[]): string {
  if (!related.length) return "";
  const lines = related.map((r) => `- [[${r.title}]] · ${Math.round(r.score * 100)}% related`);
  return `\n\n## Related notes\n\n${lines.join("\n")}\n`;
}

/**
 * Ingest a website: Readability → clean markdown body. Works WITHOUT a key
 * (no AI summary/tags in that case). With a key, prepend AI summary + tags +
 * related notes.
 */
export async function ingestWebsite(
  url: string,
  cfg: Settings,
  store: VaultStore,
  engine: EmbeddingEngine,
  router: ProviderRouter,
  opts: IngestOptions = {}
): Promise<IngestOutcome> {
  const warnings: string[] = [];
  // For web, any scope is a topic (time ranges only apply to YouTube).
  const parsed = parseScope(opts.scope, false);
  const topic = parsed.kind === "topic" ? parsed.topic : "";
  const contentOnly = opts.output === "content";
  let scopeLabel = ""; // set when a topic scope is actually applied
  let html = "";
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } catch (e) {
    throw new ProviderError(
      `Could not fetch that page (${e instanceof Error ? e.message : "network error"}). Check the address and your internet connection.`
    );
  }

  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;
  const reader = new Readability(doc);
  const article = reader.parse();

  let title = "";
  let markdownBody = "";

  if (article && article.content && article.textContent && article.textContent.trim().length > 40) {
    title = (article.title || doc.title || "Web clipping").trim();
    markdownBody = turndown.turndown(article.content).trim();
  } else {
    // Readability failed (paywall / JS-heavy). Save a stub and prompt the user.
    title = (doc.title || "Web clipping").trim();
    warnings.push(
      "This page couldn't be read automatically (it may be behind a login or built with heavy JavaScript). The link is saved — you can paste the text in by hand."
    );
    markdownBody = `> We couldn't automatically read this page. Open it in your browser and paste the text here.\n\n[Open the original page](${url})`;
  }

  // Keyless + a topic asked for → honest note, save the full page (spec).
  if (topic && usableProviders(cfg).length === 0) {
    warnings.push("Selecting a section needs AI — saved the full page instead.");
  }

  // AI enrichment (optional): topic extraction (if asked), then summary + tags,
  // plus a light structure pass over the article body.
  let header = "";
  let aiTags: string[] = [];
  let extracted = false; // topic section was pulled out → skip the reformat pass
  let viaProvider: ProviderId | null = null; // which provider actually answered
  if (article && markdownBody && usableProviders(cfg).length > 0) {
    try {
      // Topic scope: pull out only the relevant section(s), verbatim. Do this
      // first so the summary describes the kept part, not the whole page.
      if (topic) {
        try {
          const { result: sec } = await router.runTask(cfg, "topic-extract", (p) =>
            extractSection(p, markdownBody, topic)
          );
          if (sec.matched && sec.markdown.trim()) {
            markdownBody = sec.markdown.trim();
            extracted = true;
            scopeLabel = topic;
          } else {
            warnings.push(
              `Couldn't find a part about "${topic}" on this page, so the whole page was saved.`
            );
          }
        } catch {
          warnings.push(`Couldn't select the "${topic}" part, so the whole page was saved.`);
        }
      }

      const { result: summaryJson, providerId } = await router.runTask(cfg, "summarize", (p) =>
        p.complete([
          {
            role: "system",
            content:
              "You summarize web articles for a personal knowledge base. Reply ONLY with JSON: {\"summary\": \"2-3 sentence plain summary\", \"tags\": [\"lowercase-hyphenated\", ...up to 5]}.",
          },
          {
            role: "user",
            content: `Title: ${title}${scopeLabel ? `\nFocus only on this part: ${scopeLabel}` : ""}\n\n${(extracted ? markdownBody : article.textContent || "").slice(0, 12000)}`,
          },
        ])
      );
      viaProvider = providerId;
      const parsed = JSON.parse(summaryJson.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim());
      if (parsed.summary) header = `**Summary.** ${String(parsed.summary).trim()}\n\n`;
      if (Array.isArray(parsed.tags)) aiTags = parsed.tags.map((t: any) => String(t).replace(/^#/, "").trim()).filter(Boolean);

      // Structure pass (skip very long pieces, and skip when we extracted a
      // topic section — extraction is already verbatim and we don't want to
      // re-touch it).
      if (!extracted && countWords(markdownBody) <= FORMAT_WORD_LIMIT) {
        try {
          const { result: formatted } = await router.runTask(cfg, "format", (p) =>
            formatText(p, markdownBody, "clipping")
          );
          if (formatted.trim()) markdownBody = formatted.trim();
        } catch {
          /* keep the un-formatted body; not worth surfacing */
        }
      }
    } catch (e) {
      if (e instanceof NoKeyError) {
        // Fully expected keyless path — no summary, just a gentle note.
        header = "";
      } else {
        warnings.push("Saved the page, but the AI summary step was skipped (the AI service was unavailable).");
      }
    }
  }
  // Quiet "via <provider>" note when a non-default provider did the summary, so
  // the user can see the failover happened (mirrors the Ask/format badge).
  if (viaProvider && viaProvider !== "gemini") {
    warnings.push(`Summarized via ${providerLabel(viaProvider)}.`);
  }

  // Related notes via embeddings (only if we have an index).
  let related: { title: string; score: number }[] = [];
  if (engine.hasEmbeddings && header) {
    try {
      const qv = await engine.embedQuery(cfg, `${title}\n${(article?.textContent || "").slice(0, 4000)}`);
      related = engine.semanticSearch(qv, 5, 0.6).map((r) => ({ title: r.title, score: r.score }));
    } catch {
      /* ignore */
    }
  }

  const tags = ["clipping", "web", ...aiTags];
  const frontmatter =
    `---\n` +
    `title: ${escapeYaml(title)}\n` +
    `source: ${url}\n` +
    `type: web\n` +
    `saved: ${todayISO()}\n` +
    (scopeLabel ? `scope: ${escapeYaml(scopeLabel)}\n` : "") +
    `tags:${yamlList([...new Set(tags)])}\n` +
    `---\n\n`;

  const scopeNote = scopeLabel ? `*Just the part about “${scopeLabel}”.*\n\n` : "";
  const content =
    frontmatter +
    `# ${title}\n\n` +
    header +
    scopeNote +
    `*Saved from [${hostOf(url)}](${url}) on ${todayISO()}.*\n\n---\n\n` +
    markdownBody +
    relatedSection(related) +
    "\n";

  // Content mode: hand back the markdown, write nothing, create no embeddings.
  if (contentOnly) {
    return { id: "", title, type: "web", warnings, markdown: content };
  }

  const id = store.uniqueId(title, opts.folder || "Clippings");
  store.write(id, content);
  return { id, title, type: "web", warnings };
}

/**
 * Ingest a YouTube video, text-first. The transcript ladder (captions →
 * bundled yt-dlp) runs FIRST and needs no AI, so a video saves even with the
 * key off or the daily quota spent — you get a full timestamped transcript plus
 * an honest note that the AI summary was skipped. When AI IS available it only
 * summarises/structures that text (far cheaper than watching the video). Only if
 * the ladder finds no transcript at all do we fall back to Gemini reading the
 * video natively (which also honours a time/topic scope).
 */
export async function ingestYouTube(
  url: string,
  cfg: Settings,
  store: VaultStore,
  engine: EmbeddingEngine,
  router: ProviderRouter,
  opts: IngestOptions = {}
): Promise<IngestOutcome> {
  const warnings: string[] = [];
  const videoId = extractVideoId(url);
  const contentOnly = opts.output === "content";
  let title = "YouTube video";
  let summary = "";
  let keyPoints: string[] = [];
  let transcriptMd = "";
  let transcriptVia: "captions" | "yt-dlp" | "gemini" = "gemini";

  // AI is now OPTIONAL for video capture. The transcript ladder runs without AI;
  // AI (via the router) only summarises/structures the text when available.
  const aiOn = usableProviders(cfg).length > 0;
  // Native video reading needs Gemini specifically (enabled + keyed).
  const geminiUsable = usableProviders(cfg).includes("gemini");

  // Scope: a time range or a topic. Time ranges are applied LOCALLY to the
  // transcript cues (no AI); a topic is extracted from the transcript text with
  // AI (or, on the native fallback, passed to Gemini). A human-readable label
  // lands in the note's frontmatter + a banner line.
  const parsed = parseScope(opts.scope, true);
  let scopeLabel = "";
  if (parsed.kind === "time") scopeLabel = parsed.label;
  else if (parsed.kind === "topic") scopeLabel = parsed.topic;

  // Gemini's video reader is strict about URL shape (extra params like &t= or
  // &list= make it fetch an HTML page → INVALID_ARGUMENT). Always use the
  // canonical watch URL; keep the user's original URL for the note's source.
  const canonical = videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;

  // ---- Rung: transcript ladder (no AI needed) ----
  let ladder: TranscriptResult | null = null;
  try {
    ladder = await fetchTranscript(videoId, canonical);
  } catch {
    ladder = null; // ladder is best-effort; native path below is the fallback
  }

  if (ladder && ladder.segments.length) {
    transcriptVia = ladder.via;
    title = ladder.title || title;
    let segments = ladder.segments;

    // TIME scope: filter cues to the requested window, entirely locally.
    if (parsed.kind === "time") {
      const start = parsed.startSec;
      const end = parsed.endSec ?? Infinity;
      const inRange = segments.filter((s) => s.startSec >= start && s.startSec <= end);
      if (inRange.length) {
        segments = inRange;
      } else {
        warnings.push(`Couldn't find anything in the ${scopeLabel} part of this video, so the whole transcript was saved.`);
        scopeLabel = "";
      }
    }

    // Build the timestamped transcript markdown locally (absolute video time).
    transcriptMd = segmentsToMarkdown(segments);
    const plainText = segmentsToPlainText(segments);

    // AI enrichment (optional): topic-scope extraction (text), then summary +
    // key points. Any AI failure (quota/key/network) → transcript-only + note.
    let aiSkipped = false;
    let viaProvider: ProviderId | null = null;
    if (aiOn) {
      // Topic scope: pull only the relevant part(s) out of the transcript TEXT.
      if (parsed.kind === "topic") {
        try {
          const { result: sec } = await router.runTask(cfg, "topic-extract", (p) =>
            extractSection(p, transcriptMd, scopeLabel)
          );
          if (sec.matched && sec.markdown.trim()) {
            transcriptMd = sec.markdown.trim();
          } else {
            warnings.push(`Couldn't find a part about “${scopeLabel}” in this video, so the whole transcript was saved.`);
            scopeLabel = "";
          }
        } catch (e) {
          if (isQuotaError(e)) aiSkipped = true;
          warnings.push(`Couldn't select the “${scopeLabel}” part, so the whole transcript was saved.`);
          scopeLabel = "";
        }
      }

      if (!aiSkipped) {
        try {
          const { result: out, providerId } = await router.runTask(cfg, "summarize", (p) =>
            p.complete([
              {
                role: "system",
                content:
                  'Summarize this video transcript. Reply ONLY JSON: {"summary":"2-3 sentences","keyPoints":["...",...up to 6]}.',
              },
              { role: "user", content: `${title}\n\n${plainText.slice(0, 12000)}` },
            ])
          );
          viaProvider = providerId;
          const p = JSON.parse(out.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim());
          summary = p.summary || "";
          keyPoints = Array.isArray(p.keyPoints) ? p.keyPoints.map(String) : [];
        } catch (e) {
          aiSkipped = true;
        }
      }
    }

    // Honest warning when the summary was skipped (no key, or quota spent). The
    // transcript is fully saved and searchable; embeddings/entities backfill
    // through the existing QuotaGuard path once the quota refreshes.
    if (!aiOn || aiSkipped) {
      warnings.push(
        "Transcript saved — the AI summary was skipped for now (no key or the daily AI limit was reached). It's still fully searchable, and the summary will fill in later."
      );
    } else if (viaProvider && viaProvider !== "gemini") {
      warnings.push(`Summarized via ${providerLabel(viaProvider)}.`);
    }
  } else {
    // ---- Ladder empty → Gemini native video reader (unchanged path) ----
    // Carry over any warning the ladder left (e.g. yt-dlp saw a private video).
    if (ladder?.warning) {
      warnings.push(`The transcript tool couldn't read this video (${ladder.warning}).`);
    }

    // The native reader needs Gemini specifically. If we can't use it, fail with
    // honest, actionable guidance rather than saving an empty note.
    if (!geminiUsable) {
      if (!aiOn) {
        throw new NoKeyError();
      }
      throw new ProviderError(
        "No transcript was available for this video (it may have captions disabled), and reading " +
          "the video directly needs a Gemini key. Add a free Gemini key in Settings " +
          "(aistudio.google.com) and try again, or pick a video that has captions."
      );
    }

    // Time/topic scope passes through as Gemini videoMetadata offsets / prompt.
    let ytScope: YouTubeScope | undefined;
    if (parsed.kind === "time") ytScope = { startSec: parsed.startSec, endSec: parsed.endSec };
    else if (parsed.kind === "topic") ytScope = { topic: parsed.topic };

    try {
      // The "video" task chain is Gemini-only; route so usage is tracked.
      const { result } = await router.runTask(cfg, "video", (p) => p.ingestYouTube(canonical, ytScope));
      transcriptVia = "gemini";
      title = result.title || title;
      summary = result.summary;
      keyPoints = result.keyPoints;
      transcriptMd = result.transcriptMarkdown;
      if (ytScope && !transcriptMd.trim() && parsed.kind === "topic") {
        warnings.push(`Couldn't find a part about “${scopeLabel}” in this video.`);
      }
    } catch (e) {
      if (e instanceof NoKeyError) throw e;
      const nativeError = e instanceof Error ? e.message : String(e);
      if (/quota|RESOURCE_EXHAUSTED|\b429\b/i.test(nativeError)) {
        throw new ProviderError(
          "No captions were available for this video, so it needs Google's AI to read it directly — " +
            "but your free Gemini quota for today is used up (reading videos consumes it quickly). " +
            "It refills daily: try again in a few hours, or add a video that has captions (those save " +
            "without using any quota)."
        );
      }
      throw new ProviderError(
        "This video couldn't be read — it may be private, a live stream, region-locked, or have " +
          `captions disabled. Try another public video link. (Technical detail: ${nativeError})`
      );
    }
  }

  const thumb = videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : "";

  // Related notes.
  let related: { title: string; score: number }[] = [];
  if (engine.hasEmbeddings) {
    try {
      const qv = await engine.embedQuery(cfg, `${title}\n${summary}\n${transcriptMd.slice(0, 3000)}`);
      related = engine.semanticSearch(qv, 5, 0.6).map((r) => ({ title: r.title, score: r.score }));
    } catch {
      /* ignore */
    }
  }

  const frontmatter =
    `---\n` +
    `title: ${escapeYaml(title)}\n` +
    `source: ${url}\n` +
    `type: youtube\n` +
    `saved: ${todayISO()}\n` +
    `transcript_via: ${transcriptVia}\n` +
    (scopeLabel ? `scope: ${escapeYaml(scopeLabel)}\n` : "") +
    `tags:${yamlList(["clipping", "youtube", "video"])}\n` +
    `---\n\n`;

  const scopeNote =
    scopeLabel
      ? parsed.kind === "time"
        ? `*Just the ${scopeLabel} part of the video.*\n\n`
        : `*Just the part(s) about “${scopeLabel}”.*\n\n`
      : "";
  const kp = keyPoints.length ? `\n**Key points**\n\n${keyPoints.map((k) => `- ${k}`).join("\n")}\n` : "";
  const content =
    frontmatter +
    `# ${title}\n\n` +
    (thumb ? `![Video thumbnail](${thumb})\n\n` : "") +
    (summary ? `**Summary.** ${summary}\n${kp}\n` : "") +
    scopeNote +
    `*Watch on [YouTube](${url}) · saved ${todayISO()}.*\n\n---\n\n` +
    `# Transcript\n\n` +
    (transcriptMd || "_Transcript unavailable._") +
    relatedSection(related) +
    "\n";

  // Content mode: hand back the markdown, write nothing, create no embeddings.
  if (contentOnly) {
    return { id: "", title, type: "youtube", warnings, markdown: content };
  }

  const id = store.uniqueId(title, opts.folder || "Clippings");
  store.write(id, content);
  return { id, title, type: "youtube", warnings };
}

function fmtTime(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function extractVideoId(url: string): string {
  const patterns = [
    /[?&]v=([\w-]{11})/,
    /youtu\.be\/([\w-]{11})/,
    /shorts\/([\w-]{11})/,
    /embed\/([\w-]{11})/,
    /live\/([\w-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return "";
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function escapeYaml(s: string): string {
  const needsQuote = /[:#\[\]{}",&*?|<>=!%@`]/.test(s) || /^\s|\s$/.test(s);
  if (needsQuote) return `"${s.replace(/"/g, '\\"')}"`;
  return s;
}
