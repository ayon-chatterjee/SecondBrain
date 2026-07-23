// Unlinked mentions — other notes whose plain text names this note's title but
// without a [[link]]. "Link it" wraps the first such occurrence in [[ ]] and
// saves through the normal store.write path (so history + index update).

import type { VaultStore } from "./vault.ts";

export interface UnlinkedMention {
  id: string; // the note that mentions this title
  title: string; // that note's title
  context: string; // a snippet around the mention
}

/** Escape a string for use inside a RegExp. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Find a case-insensitive whole-word occurrence of `title` in `body` that is
 * NOT already inside a [[wikilink]] and NOT inside a markdown link/URL. Returns
 * the match index, or -1.
 */
function findUnlinkedIndex(body: string, title: string): number {
  const re = new RegExp(`(^|[^\\w\\[])(${escapeRe(title)})(?=$|[^\\w\\]])`, "i");
  let searchFrom = 0;
  // Iterate matches, skipping any that fall inside [[ ]].
  while (searchFrom <= body.length) {
    const slice = body.slice(searchFrom);
    const m = re.exec(slice);
    if (!m) return -1;
    const matchIdx = searchFrom + m.index + m[1].length;
    // Guard: not already wikilinked (look back for "[[" without a closing "]]").
    const before = body.slice(0, matchIdx);
    const lastOpen = before.lastIndexOf("[[");
    const lastClose = before.lastIndexOf("]]");
    const insideWikilink = lastOpen > lastClose;
    if (!insideWikilink) return matchIdx;
    searchFrom = matchIdx + m[2].length;
  }
  return -1;
}

/** All notes that mention this note's title in plain text (unlinked). */
export function unlinkedMentions(store: VaultStore, id: string): UnlinkedMention[] {
  const meta = store.getMeta(id);
  if (!meta) return [];
  const title = meta.title.trim();
  if (title.length < 4) return []; // too short to be meaningful

  const out: UnlinkedMention[] = [];
  for (const other of store.list()) {
    if (other.id === id) continue;
    // Skip notes that already link here (they're backlinks, not unlinked).
    if (other.outlinks.includes(id)) continue;
    const body = store.getBody(other.id);
    const idx = findUnlinkedIndex(body, title);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 60);
    const end = Math.min(body.length, idx + title.length + 60);
    const context =
      (start > 0 ? "…" : "") +
      body.slice(start, end).replace(/\s+/g, " ").trim() +
      (end < body.length ? "…" : "");
    out.push({ id: other.id, title: other.title, context });
  }
  return out;
}

/**
 * Wrap the first unlinked occurrence of `targetTitle` in `sourceId`'s body with
 * [[ ]] and save. Returns the new source meta, or null if nothing was linked.
 */
export function linkMention(
  store: VaultStore,
  sourceId: string,
  targetTitle: string
): { linked: boolean } {
  const src = store.get(sourceId);
  if (!src) return { linked: false };
  const idx = findUnlinkedIndex(src.body, targetTitle.trim());
  if (idx === -1) return { linked: false };

  const matched = src.body.slice(idx, idx + targetTitle.trim().length);
  const newBody = src.body.slice(0, idx) + `[[${matched}]]` + src.body.slice(idx + matched.length);
  // Reassemble raw (frontmatter + new body) and save through the normal path.
  const fm = src.raw.match(/^---\n[\s\S]*?\n---\n/);
  const newRaw = (fm ? fm[0] + "\n" : "") + newBody;
  store.write(sourceId, newRaw);
  return { linked: true };
}
