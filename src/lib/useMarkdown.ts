// Shared hydration for rendered markdown: fills ![[embeds]], applies heading
// anchors, and returns a click handler that resolves wikilinks, in-note heading
// jumps, and embed "open" links. Used by both the editor Read mode and the
// graph PreviewDrawer so behavior stays identical.

import { useCallback, useEffect } from "react";
import { hydrateEmbeds } from "./embeds";
import { api } from "./api";

export interface UseMarkdownOpts {
  /** Ref to the container that has dangerouslySetInnerHTML markdown. */
  ref: React.RefObject<HTMLElement>;
  /** All note titles (lowercased) for wikilink/embed resolution. */
  knownTitles: Set<string>;
  /** Re-hydrate whenever this changes (usually the rendered HTML string). */
  rendered: string;
  /** Open a note — in the drawer this swaps notes; elsewhere it navigates. */
  onOpenNote: (id: string) => void;
  /**
   * Extra re-hydrate triggers — e.g. a "read mode is now visible" flag. The
   * container only exists in the DOM while visible, so we must re-run once it
   * mounts even if `rendered` didn't change.
   */
  extraDeps?: unknown[];
}

/** Scroll to a heading anchor within a container (or the page). */
function scrollToHeading(container: HTMLElement | null, slug: string) {
  const scope = container || document;
  const el = scope.querySelector<HTMLElement>(`#h-${CSS.escape(slug)}`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function useMarkdown(opts: UseMarkdownOpts) {
  const { ref, knownTitles, rendered, onOpenNote } = opts;
  const extraDeps = opts.extraDeps ?? [];
  // Hydrate embeds whenever the rendered HTML changes or the container mounts.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    hydrateEmbeds(root, knownTitles, {
      onOpen: (id) => onOpenNote(id),
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendered, ...extraDeps]);

  const onClick = useCallback(
    (e: React.MouseEvent) => {
      const t = e.target as HTMLElement;

      // Embed "open" link.
      const open = t.closest("[data-embed-open]") as HTMLElement | null;
      if (open) {
        e.preventDefault();
        const id = decodeURIComponent(open.dataset.embedOpen || "");
        if (id) onOpenNote(id);
        return;
      }

      // In-note heading anchor ([[#Heading]]).
      const anchor = t.closest(".wikilink-anchor") as HTMLElement | null;
      if (anchor && !anchor.dataset.wikilink) {
        e.preventDefault();
        scrollToHeading(ref.current, anchor.dataset.heading || "");
        return;
      }

      // Wikilink → note (optionally scrolling to a heading once opened).
      const wl = t.closest("[data-wikilink]") as HTMLElement | null;
      if (wl) {
        e.preventDefault();
        if (wl.dataset.exists !== "true") return;
        const target = decodeURIComponent(wl.dataset.wikilink || "");
        api.linkSuggest(target).then((r) => {
          const exact =
            r.suggestions.find((s) => s.title.toLowerCase() === target.toLowerCase()) ||
            r.suggestions[0];
          if (exact) onOpenNote(exact.id);
        });
        return;
      }
    },
    [ref, onOpenNote]
  );

  return { onClick, scrollToHeading };
}
