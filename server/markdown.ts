// Markdown parsing helpers: wikilinks, markdown links, headings, chunking.

/** A [[wikilink]] or [[wikilink|alias]] or [[note#heading]] reference. */
export interface LinkRef {
  target: string; // the note name portion, without #heading or |alias
  raw: string;
}

const WIKILINK_RE = /\[\[([^\]]+?)\]\]/g;
const MD_LINK_RE = /\[[^\]]*?\]\(([^)]+?)\)/g;

/** Extract [[wikilinks]] from markdown body. Strips alias and heading anchors. */
export function extractWikilinks(body: string): LinkRef[] {
  const out: LinkRef[] = [];
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(body))) {
    let inner = m[1].trim();
    // Handle embeds ![[...]] — the ! is outside the capture; treat same.
    // strip alias:  Note|Alias -> Note
    const pipe = inner.indexOf("|");
    if (pipe !== -1) inner = inner.slice(0, pipe);
    // strip heading:  Note#Section -> Note
    const hash = inner.indexOf("#");
    if (hash !== -1) inner = inner.slice(0, hash);
    inner = inner.trim();
    if (inner) out.push({ target: inner, raw: m[0] });
  }
  return out;
}

/** Extract relative markdown links to local .md files. */
export function extractMarkdownNoteLinks(body: string): LinkRef[] {
  const out: LinkRef[] = [];
  let m: RegExpExecArray | null;
  MD_LINK_RE.lastIndex = 0;
  while ((m = MD_LINK_RE.exec(body))) {
    const href = m[1].trim();
    if (/^https?:\/\//i.test(href) || href.startsWith("#") || href.startsWith("mailto:")) continue;
    if (!/\.md($|#|\?)/i.test(href)) continue;
    const clean = decodeURIComponent(href.split("#")[0].replace(/^\.\//, ""));
    out.push({ target: clean, raw: m[0] });
  }
  return out;
}

/** Derive a display title from frontmatter or first H1 or filename. */
export function deriveTitle(
  frontmatter: Record<string, unknown>,
  body: string,
  filename: string
): string {
  const fmTitle = frontmatter.title;
  if (typeof fmTitle === "string" && fmTitle.trim()) return fmTitle.trim();
  const h1 = body.match(/^\s*#\s+(.+?)\s*$/m);
  if (h1) return h1[1].trim();
  return filename.replace(/\.md$/i, "");
}

/** Normalize a note name for link resolution (case-insensitive, no ext). */
export function normalizeName(name: string): string {
  return name
    .replace(/\.md$/i, "")
    .replace(/\\/g, "/")
    .trim()
    .toLowerCase();
}

/** Count words in a markdown body (rough, good enough for stats). */
export function countWords(body: string): number {
  const text = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`~\-\[\]()!]/g, " ");
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length;
}

export interface Chunk {
  heading: string;
  text: string;
  hash: string;
}

/** Simple deterministic hash for change detection. */
export function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = (h * 33) ^ s.charCodeAt(i);
  }
  // unsigned hex
  return (h >>> 0).toString(16);
}

/**
 * Chunk a note by heading, capping each chunk at ~maxChars.
 * Long sections are split further so embeddings stay within limits.
 */
export function chunkByHeading(body: string, maxChars = 1500): Chunk[] {
  const lines = body.split(/\r?\n/);
  const sections: { heading: string; lines: string[] }[] = [];
  let current = { heading: "", lines: [] as string[] };
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      if (current.lines.length || current.heading) sections.push(current);
      current = { heading: h[2].trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length || current.heading) sections.push(current);

  const chunks: Chunk[] = [];
  for (const sec of sections) {
    const text = sec.lines.join("\n").trim();
    if (!text && !sec.heading) continue;
    const full = (sec.heading ? sec.heading + "\n" : "") + text;
    if (full.length <= maxChars) {
      if (full.trim()) chunks.push({ heading: sec.heading, text: full.trim(), hash: hashString(full) });
      continue;
    }
    // Split oversized sections on paragraph boundaries.
    const paras = text.split(/\n\s*\n/);
    let buf = sec.heading ? sec.heading + "\n" : "";
    for (const p of paras) {
      if ((buf + "\n" + p).length > maxChars && buf.trim()) {
        chunks.push({ heading: sec.heading, text: buf.trim(), hash: hashString(buf) });
        buf = sec.heading ? sec.heading + "\n" + p : p;
      } else {
        buf += (buf ? "\n\n" : "") + p;
      }
    }
    if (buf.trim()) chunks.push({ heading: sec.heading, text: buf.trim(), hash: hashString(buf) });
  }
  return chunks.length ? chunks : [{ heading: "", text: body.trim() || "(empty)", hash: hashString(body) }];
}

/** Build a plain-text snippet around the first occurrence of any term. */
export function snippetAround(body: string, terms: string[], len = 180): string {
  const plain = body.replace(/\s+/g, " ").trim();
  const lower = plain.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i !== -1 && (idx === -1 || i < idx)) idx = i;
  }
  if (idx === -1) return plain.slice(0, len) + (plain.length > len ? "…" : "");
  const start = Math.max(0, idx - Math.floor(len / 3));
  const end = Math.min(plain.length, start + len);
  return (start > 0 ? "…" : "") + plain.slice(start, end).trim() + (end < plain.length ? "…" : "");
}
