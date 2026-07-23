// Embed/transclusion hydration for rendered markdown.
//
// renderMarkdown() emits <div class="embed" data-embed-target data-embed-heading>
// placeholders for ![[Note]] / ![[Note#Heading]]. This module fills them in on
// the client: resolve the title → note, fetch its body (or the section under a
// heading), render it inline (recursively, depth ≤ 2), guard against cycles,
// and add an "open" link. Called from a useEffect after the HTML is in the DOM.

import { api } from "./api";
import { renderMarkdown, sectionUnderHeading, slugify } from "./markdown";

const MAX_DEPTH = 2;

// Small in-session cache: title(lower) → resolved note id (or null if missing).
const idCache = new Map<string, string | null>();

async function resolveId(title: string): Promise<string | null> {
  const key = title.trim().toLowerCase();
  if (idCache.has(key)) return idCache.get(key)!;
  let id: string | null = null;
  try {
    const r = await api.linkSuggest(title);
    const exact = r.suggestions.find((s) => s.title.toLowerCase() === key) || r.suggestions[0];
    id = exact ? exact.id : null;
  } catch {
    id = null;
  }
  idCache.set(key, id);
  return id;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Hydrate all .embed placeholders inside `root`. `knownTitles` is used so nested
 * wikilinks render correctly. `ancestry` is the set of note ids already on the
 * embed stack (cycle guard). `onOpen` (optional) is wired to embed "open" links.
 */
export async function hydrateEmbeds(
  root: HTMLElement,
  knownTitles: Set<string>,
  opts: { depth?: number; ancestry?: Set<string>; onOpen?: (id: string) => void } = {}
): Promise<void> {
  const depth = opts.depth ?? 1;
  const ancestry = opts.ancestry ?? new Set<string>();

  const nodes = Array.from(root.querySelectorAll<HTMLElement>(".embed[data-embed-target]"));
  await Promise.all(
    nodes.map(async (el) => {
      if (el.dataset.embedDone) return;
      el.dataset.embedDone = "1";
      const target = el.dataset.embedTarget || "";
      const heading = el.dataset.embedHeading || "";

      if (depth > MAX_DEPTH) {
        el.innerHTML = `<div class="embed-note">Embed of “${esc(target)}” hidden (too deeply nested).</div>`;
        return;
      }

      const id = await resolveId(target);
      if (!id) {
        el.classList.add("embed-missing");
        el.innerHTML = `<div class="embed-note">Can't find a note called “${esc(target)}”.</div>`;
        return;
      }
      if (ancestry.has(id)) {
        el.innerHTML = `<div class="embed-note">Skipped “${esc(target)}” to avoid a loop.</div>`;
        return;
      }

      let note;
      try {
        note = await api.getNote(id);
      } catch {
        el.innerHTML = `<div class="embed-note">Couldn't load “${esc(target)}”.</div>`;
        return;
      }

      let bodyMd = note.body;
      if (heading) {
        const sec = sectionUnderHeading(note.body, slugify(heading));
        bodyMd = sec ?? `*(Couldn't find the “${heading}” section.)*`;
      }

      const inner = renderMarkdown(bodyMd, knownTitles);
      el.innerHTML =
        `<div class="embed-head"><span class="embed-title">${esc(note.title)}${
          heading ? ` › ${esc(heading)}` : ""
        }</span><a class="embed-open" data-embed-open="${encodeURIComponent(id)}">open ↗</a></div>` +
        `<div class="embed-body prose-note">${inner}</div>`;

      // Recurse into this embed's own embeds (depth+1), tracking ancestry.
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(id);
      const bodyEl = el.querySelector<HTMLElement>(".embed-body");
      if (bodyEl) {
        await hydrateEmbeds(bodyEl, knownTitles, {
          depth: depth + 1,
          ancestry: nextAncestry,
          onOpen: opts.onOpen,
        });
      }
    })
  );
}
