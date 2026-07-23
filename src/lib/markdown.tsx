// Compact, safe-ish markdown → HTML renderer for note preview.
// Handles headings (with stable slug anchors), bold/italic, links, images,
// lists, blockquotes, callouts, code (highlight.js), hr, [[wikilinks]],
// [[Note#Heading]] anchors, and ![[embeds]] (hydrated client-side). Kept
// dependency-light per the plan; input is the user's own notes.

import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml"; // html
import css from "highlight.js/lib/languages/css";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import yaml from "highlight.js/lib/languages/yaml";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";

// Register ~12 common languages only, to keep the bundle light.
let hljsReady = false;
function ensureHljs() {
  if (hljsReady) return;
  hljs.registerLanguage("javascript", javascript);
  hljs.registerLanguage("js", javascript);
  hljs.registerLanguage("typescript", typescript);
  hljs.registerLanguage("ts", typescript);
  hljs.registerLanguage("python", python);
  hljs.registerLanguage("py", python);
  hljs.registerLanguage("bash", bash);
  hljs.registerLanguage("sh", bash);
  hljs.registerLanguage("shell", bash);
  hljs.registerLanguage("json", json);
  hljs.registerLanguage("html", xml);
  hljs.registerLanguage("xml", xml);
  hljs.registerLanguage("css", css);
  hljs.registerLanguage("markdown", markdown);
  hljs.registerLanguage("md", markdown);
  hljs.registerLanguage("sql", sql);
  hljs.registerLanguage("yaml", yaml);
  hljs.registerLanguage("yml", yaml);
  hljs.registerLanguage("go", go);
  hljs.registerLanguage("rust", rust);
  hljsReady = true;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** Stable, URL-ish slug for a heading — matches Obsidian-ish anchoring. */
export function slugify(text: string): string {
  return text
    .replace(/[#*_`~\[\]()]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const CALLOUT_META: Record<string, { label: string; cls: string }> = {
  note: { label: "Note", cls: "callout-note" },
  info: { label: "Info", cls: "callout-note" },
  tip: { label: "Tip", cls: "callout-tip" },
  hint: { label: "Tip", cls: "callout-tip" },
  success: { label: "Success", cls: "callout-tip" },
  warning: { label: "Warning", cls: "callout-warning" },
  caution: { label: "Warning", cls: "callout-warning" },
  danger: { label: "Warning", cls: "callout-warning" },
  important: { label: "Important", cls: "callout-important" },
};

function calloutIcon(cls: string): string {
  // Small inline SVGs so callouts need no icon component here.
  if (cls === "callout-tip")
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12c.7.7 1 1.4 1 2h6c0-.6.3-1.3 1-2a7 7 0 0 0-4-12Z"/></svg>`;
  if (cls === "callout-warning")
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>`;
  if (cls === "callout-important")
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>`;
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>`;
}

function inline(text: string, knownTitles: Set<string>): string {
  let t = escapeHtml(text);

  // embeds ![[Note]] / ![[Note#Heading]] → placeholder for client hydration.
  t = t.replace(/!\[\[([^\]]+?)\]\]/g, (_m, inner) => {
    const [rawTarget, alias] = String(inner).split("|");
    const [target, heading] = rawTarget.split("#");
    const tt = target.trim();
    const hh = (heading || "").trim();
    return `<div class="embed" data-embed-target="${escapeAttr(tt)}"${
      hh ? ` data-embed-heading="${escapeAttr(hh)}"` : ""
    }><div class="embed-loading">Loading “${escapeHtml(alias ? String(alias).trim() : tt)}”…</div></div>`;
  });

  // images ![alt](url) — attachment-relative paths are served from /attachments,
  // so root-anchor them (otherwise they'd resolve against /note/… and 404).
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => {
    const src = /^attachments\//.test(url) ? `/${url}` : url;
    return `<img src="${src}" alt="${alt}" loading="lazy" />`;
  });

  // wikilinks [[Note]] / [[Note|Alias]] / [[Note#Heading]]
  t = t.replace(/\[\[([^\]]+?)\]\]/g, (_m, inner) => {
    const [rawTarget, alias] = String(inner).split("|");
    const [rawName, heading] = rawTarget.split("#");
    const target = rawName.trim();
    const hh = (heading || "").trim();
    const label = (alias || rawTarget).trim();
    // Same-note heading anchor: [[#Heading]] → scroll within this note.
    if (!target && hh) {
      return `<a class="wikilink wikilink-anchor" data-heading="${escapeAttr(slugify(hh))}">${label}</a>`;
    }
    const exists = knownTitles.has(target.toLowerCase());
    const cls = exists ? "wikilink" : "wikilink wikilink-missing";
    return `<a class="${cls}" data-wikilink="${encodeURIComponent(target)}"${
      hh ? ` data-heading="${escapeAttr(slugify(hh))}"` : ""
    } data-exists="${exists}">${label}</a>`;
  });

  // markdown links [text](url)
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, url) => {
    const safe = /^https?:|^mailto:|^#|^\//.test(url) ? url : "#";
    const ext = /^https?:/.test(url) ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${safe}"${ext}>${label}</a>`;
  });

  // bold, italic, inline code
  t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
  t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  t = t.replace(/_([^_]+)_/g, "<em>$1</em>");

  return t;
}

export function renderMarkdown(md: string, knownTitles: Set<string>): string {
  ensureHljs();
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  const seenSlugs = new Map<string, number>();
  let i = 0;
  let inList: "ul" | "ol" | null = null;

  const uniqueSlug = (base: string): string => {
    const n = seenSlugs.get(base) || 0;
    seenSlugs.set(base, n + 1);
    return n === 0 ? base : `${base}-${n}`;
  };

  const closeList = () => {
    if (inList) {
      html.push(`</${inList}>`);
      inList = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // fenced code
    if (/^```/.test(line)) {
      closeList();
      const lang = line.slice(3).trim().split(/\s+/)[0].toLowerCase();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // closing fence
      const code = buf.join("\n");
      let out: string;
      let cls = "";
      try {
        if (lang && hljs.getLanguage(lang)) {
          out = hljs.highlight(code, { language: lang }).value;
          cls = ` class="hljs language-${lang}"`;
        } else {
          out = escapeHtml(code);
          cls = lang ? ` class="language-${lang}"` : "";
        }
      } catch {
        out = escapeHtml(code);
      }
      html.push(`<pre><code${cls} data-lang="${escapeAttr(lang)}">${out}</code></pre>`);
      continue;
    }

    // horizontal rule
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeList();
      html.push("<hr />");
      i++;
      continue;
    }

    // heading (with stable slug anchor)
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeList();
      const level = h[1].length;
      const slug = uniqueSlug(slugify(h[2]));
      html.push(`<h${level} id="h-${slug}">${inline(h[2], knownTitles)}</h${level}>`);
      i++;
      continue;
    }

    // blockquote / callout (consume consecutive > lines)
    if (/^>\s?/.test(line)) {
      closeList();
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      // Callout? First line like: [!warning] Optional Title
      const first = buf[0] || "";
      const cm = first.match(/^\[!([a-zA-Z]+)\]\s*(.*)$/);
      if (cm) {
        const type = cm[1].toLowerCase();
        const meta = CALLOUT_META[type] || CALLOUT_META.note;
        const titleText = cm[2].trim() || meta.label;
        const rest = buf.slice(1).join("\n").trim();
        const bodyHtml = rest ? `<div class="callout-body">${inline(rest, knownTitles)}</div>` : "";
        html.push(
          `<div class="callout ${meta.cls}"><div class="callout-title">${calloutIcon(
            meta.cls
          )}<span>${inline(titleText, knownTitles)}</span></div>${bodyHtml}</div>`
        );
      } else {
        html.push(`<blockquote>${inline(buf.join(" "), knownTitles)}</blockquote>`);
      }
      continue;
    }

    // unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      if (inList !== "ul") {
        closeList();
        html.push("<ul>");
        inList = "ul";
      }
      html.push(`<li>${inline(line.replace(/^\s*[-*+]\s+/, ""), knownTitles)}</li>`);
      i++;
      continue;
    }

    // ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      if (inList !== "ol") {
        closeList();
        html.push("<ol>");
        inList = "ol";
      }
      html.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ""), knownTitles)}</li>`);
      i++;
      continue;
    }

    // blank
    if (/^\s*$/.test(line)) {
      closeList();
      i++;
      continue;
    }

    // paragraph (gather until blank)
    closeList();
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6}\s|>\s?|```|\s*[-*+]\s|\s*\d+\.\s|\s*(-{3,}|\*{3,}|_{3,})\s*$)/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i++;
    }
    html.push(`<p>${inline(buf.join(" "), knownTitles)}</p>`);
  }

  closeList();
  return html.join("\n");
}

/** Extract just the section under a heading (matched by slug) from a body. */
export function sectionUnderHeading(body: string, headingSlug: string): string | null {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let start = -1;
  let startLevel = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,6})\s+(.*)$/);
    if (h && slugify(h[2]) === headingSlug) {
      start = i;
      startLevel = h[1].length;
      break;
    }
  }
  if (start === -1) return null;
  const out: string[] = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,6})\s+/);
    if (h && h[1].length <= startLevel) break;
    out.push(lines[i]);
  }
  return out.join("\n").trim();
}

export interface OutlineHeading {
  level: number;
  text: string;
  slug: string;
}

/** Parse a markdown body into a flat headings list (for the outline panel). */
export function parseOutline(body: string): OutlineHeading[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: OutlineHeading[] = [];
  const seen = new Map<string, number>();
  let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (!h) continue;
    const text = h[2].replace(/[*_`]/g, "").trim();
    if (!text) continue;
    const base = slugify(h[2]);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    out.push({ level: h[1].length, text, slug: n === 0 ? base : `${base}-${n}` });
  }
  return out;
}
