// Source → raw ExtractedContent. Web pages use Readability + turndown (the same
// stack as ingest.ts); pastes/selections pass through as-is. Site-type detection
// tunes the downstream structuring prompt + frontmatter. Every path has a
// generic fallback that always produces *something* saveable.

import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import TurndownService from "turndown";
import { ProviderError } from "../providers.ts";
import type { CaptureKind, CaptureSource, ExtractedContent } from "./types.ts";

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
turndown.remove(["script", "style", "noscript", "iframe", "form"]);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Light per-site-type detection from the URL. Generic fallback always works. */
export function detectSiteKind(url: string): CaptureKind {
  const host = hostOf(url).toLowerCase();
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (/(^|\.)github\.com$/.test(host)) return "github";
  if (/(^|\.)reddit\.com$/.test(host)) return "reddit";
  if (host === "x.com" || host === "twitter.com" || /(^|\.)nitter\./.test(host)) return "x";
  if (/(^|\.)linkedin\.com$/.test(host)) return "linkedin";
  if (/(^|\.)(arxiv|ssrn|acm|ieee|nature|sciencedirect|springer|biorxiv|medrxiv)\.(org|com)$/.test(host))
    return "paper";
  // Docs sites and doc paths.
  if (/(^|\.)(docs?\.|readthedocs|developer\.|devdocs)/.test(host) || /\/docs?(\/|$)/.test(path))
    return "docs";
  // Pricing / product pages.
  if (/\/(pricing|plans|checkout|buy)(\/|$)/.test(path)) return "product";
  if (/(^|\.)(medium|substack|dev\.to|hashnode|wordpress|blogspot|ghost\.io)\b/.test(host)) return "blog";
  return "article";
}

/** True for a URL we should treat as a web page (http/https). */
export function looksLikeUrl(s: string): boolean {
  return /^https?:\/\//i.test((s || "").trim());
}

/** Readability + turndown over an already-loaded DOM → markdown/text/meta.
 *  When the article body is thin/absent we still surface any og:image preview
 *  and og:description so a visual page (Whimsical/Figma/Miro…) captures well. */
export function readDom(html: string, url: string): {
  title: string;
  markdown: string;
  text: string;
  meta: Record<string, string>;
  ok: boolean;
  ogImage: string;
  ogDescription: string;
} {
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;
  const reader = new Readability(doc);
  const article = reader.parse();

  const meta: Record<string, string> = { host: hostOf(url) };
  const byline = article?.byline || metaContent(doc, "author") || ogContent(doc, "article:author");
  if (byline) meta.author = String(byline).trim();
  if (article?.siteName) meta.site = article.siteName;

  // Preview image + description from Open Graph / Twitter cards (absolute URL).
  const ogImage = absoluteUrl(ogContent(doc, "og:image") || metaContent(doc, "twitter:image"), url);
  const ogDescription = (
    ogContent(doc, "og:description") || metaContent(doc, "description") || metaContent(doc, "twitter:description")
  ).trim();
  const ogSite = ogContent(doc, "og:site_name");
  if (ogSite && !meta.site) meta.site = ogSite.trim();
  const ogTitle = ogContent(doc, "og:title").trim();

  if (article && article.content && article.textContent && article.textContent.trim().length > 40) {
    return {
      title: (article.title || doc.title || "Web clipping").trim(),
      markdown: turndown.turndown(article.content).trim(),
      text: article.textContent.trim(),
      meta,
      ok: true,
      ogImage,
      ogDescription,
    };
  }
  return {
    title: (ogTitle || doc.title || "Web clipping").trim(),
    markdown: "",
    text: "",
    meta,
    ok: false,
    ogImage,
    ogDescription,
  };
}

/** Resolve a possibly-relative URL against the page URL. Empty string on failure. */
function absoluteUrl(candidate: string, base: string): string {
  const c = (candidate || "").trim();
  if (!c) return "";
  try {
    return new URL(c, base).toString();
  } catch {
    return "";
  }
}

/**
 * Build a graceful note for a page Readability can't read as text but that has a
 * preview image (Whimsical, Figma, Miro, canvas apps, image-only pages). Saves
 * the og:image preview + any description + an honest callout — never an error.
 */
export function renderVisualBoardMarkdown(
  url: string,
  ogImage: string,
  ogDescription: string
): { markdown: string; note: string } {
  const host = hostOf(url).toLowerCase();
  const isWhimsical = /(^|\.)whimsical\.com$/.test(host);
  const parts: string[] = [];
  if (ogImage) parts.push(`![preview](${ogImage})\n`);
  if (ogDescription) parts.push(`${ogDescription}\n`);

  const note = isWhimsical
    ? "This is a visual board — the boxes and arrows are drawn on a canvas the app can't read as text yet. The preview image is saved; full board reading will work with a vision AI key (coming) or via the browser extension while the board is open."
    : "This is a visual page — the content is drawn on a canvas the app can't read as text yet. The preview image is saved; full reading will work with a vision AI key (coming) or via the browser extension while the page is open.";

  parts.push(`> ${note}`);
  parts.push(`\n[Open the original page](${url})`);
  return { markdown: parts.join("\n"), note };
}

/** A page is "visual-only" when text extraction found ~nothing but a preview
 *  image exists (canvas apps like Whimsical/Figma/Miro, or image-share pages). */
export function isVisualOnlyPage(r: { markdown: string; text: string; ogImage: string }): boolean {
  return !!r.ogImage && r.text.trim().length < 40 && r.markdown.trim().length < 40;
}

/** Fetch + Readability a web page into clean markdown + text + site metadata.
 *  When `supplied` (content/html from the browser extension) is present, we use
 *  it INSTEAD of fetching — the extension already rendered the page, so this is
 *  how login/JS-gated pages (AI chats, paywalled articles) get captured. */
async function extractUrl(
  url: string,
  selection?: string,
  supplied?: { content?: string; html?: string }
): Promise<ExtractedContent> {
  const warnings: string[] = [];
  const siteKind = detectSiteKind(url);

  // If the browser handed us a selection, prefer it — it's exactly what the user
  // pointed at, no fetch needed. (Still records the URL for the source line.)
  if (selection && selection.trim().length > 20) {
    const text = selection.trim();
    return {
      title: `Selection from ${hostOf(url) || "page"}`,
      markdown: text,
      text,
      url,
      siteKind,
      meta: { host: hostOf(url) },
      warnings,
    };
  }

  // Extension supplied already-rendered content → skip the server fetch entirely.
  const suppliedContent = supplied?.content?.trim();
  const suppliedHtml = supplied?.html?.trim();
  if (suppliedContent && suppliedContent.length > 20) {
    return {
      title: `Page from ${hostOf(url) || "browser"}`,
      markdown: suppliedContent,
      text: suppliedContent,
      url,
      siteKind,
      meta: { host: hostOf(url) },
      warnings,
    };
  }
  if (suppliedHtml && suppliedHtml.length > 40) {
    const r = readDom(suppliedHtml, url);
    if (r.ok) {
      return { title: r.title, markdown: r.markdown, text: r.text, url, siteKind, meta: r.meta, warnings };
    }
    // The rendered HTML wasn't Readability-parseable; fall back to its raw text.
    const text = new JSDOM(suppliedHtml, { url }).window.document.body?.textContent?.trim() || "";
    if (text.length > 20) {
      return { title: r.title, markdown: text, text, url, siteKind, meta: r.meta, warnings };
    }
    // A visual page (canvas app) with only a preview image → graceful note.
    if (isVisualOnlyPage(r)) {
      return visualBoardContent(url, r, siteKind, warnings);
    }
    // else fall through to a server fetch as a last resort.
  }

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
      `Could not fetch that page (${
        e instanceof Error ? e.message : "network error"
      }). Check the address and your internet connection.`
    );
  }

  const r = readDom(html, url);
  if (r.ok) {
    return { title: r.title, markdown: r.markdown, text: r.text, url, siteKind, meta: r.meta, warnings };
  }
  // Readability found little/no text but there's a preview image → this is a
  // visual page (Whimsical/Figma/Miro, canvas apps, image-only pages). Save the
  // preview + an honest callout instead of a generic "couldn't read" stub.
  if (isVisualOnlyPage(r)) {
    return visualBoardContent(url, r, siteKind, warnings);
  }
  // Readability failed (paywall / JS-heavy). Save a stub, but keep going — the
  // structuring pass will just have little to work with, which is honest.
  warnings.push(
    "This page couldn't be read automatically (it may be behind a login or built with heavy JavaScript). The link is saved — you can paste the text in by hand, or use the browser extension which reads the rendered page."
  );
  const stub = `> We couldn't automatically read this page. Open it in your browser and paste the text here.\n\n[Open the original page](${url})`;
  return { title: r.title, markdown: stub, text: stub, url, siteKind, meta: r.meta, warnings };
}

/** Assemble the ExtractedContent for a visual-only page, with a friendly warning
 *  so the capture toast tells the user what happened (and what's coming). */
function visualBoardContent(
  url: string,
  r: { title: string; ogImage: string; ogDescription: string; meta: Record<string, string> },
  siteKind: CaptureKind,
  warnings: string[]
): ExtractedContent {
  const { markdown, note } = renderVisualBoardMarkdown(url, r.ogImage, r.ogDescription);
  warnings.push(note);
  // Give the structurer a little text so the note isn't empty, but the real
  // payload is the preview image + callout that renderVisualBoardMarkdown built.
  const text = [r.title, r.ogDescription, note].filter(Boolean).join("\n\n");
  return {
    title: (r.title || "Visual board").trim(),
    markdown,
    text,
    url,
    siteKind,
    meta: r.meta,
    warnings,
    visualOnly: true,
  };
}

function metaContent(doc: Document, name: string): string {
  const el = doc.querySelector(`meta[name="${name}"]`);
  return el?.getAttribute("content") || "";
}
function ogContent(doc: Document, prop: string): string {
  const el = doc.querySelector(`meta[property="${prop}"]`);
  return el?.getAttribute("content") || "";
}

/** Wrap raw pasted text / a selection as its own extracted content. */
function extractText(value: string, title?: string): ExtractedContent {
  const text = value.trim();
  const firstLine = text.split("\n").map((l) => l.trim()).find(Boolean) || "Captured note";
  return {
    title: (title || firstLine).slice(0, 120),
    markdown: text,
    text,
    siteKind: "generic",
    meta: {},
    warnings: [],
  };
}

/** Extract raw content from any capture source. Never throws for paste/selection;
 *  only a genuinely unreachable URL throws (a ProviderError with a friendly msg). */
export async function extract(source: CaptureSource): Promise<ExtractedContent> {
  if (source.kind === "url") {
    if (!looksLikeUrl(source.value)) {
      throw new ProviderError("Please paste a full web address starting with http:// or https://");
    }
    const out = await extractUrl(source.value, source.selection, {
      content: source.content,
      html: source.html,
    });
    if (source.title && (!out.title || out.title === "Web clipping" || /^Page from /.test(out.title))) {
      out.title = source.title;
    }
    return out;
  }
  // paste | selection | file(text) → treat the value as text/markdown.
  return extractText(source.value, source.title);
}
