// PreviewDrawer — slides in to preview a note in place, without leaving Explore.
//
// Renders the note body (renderMarkdown), its backlinks, and up to three
// actions: Open note (navigates to the editor), Expand from here and Center
// here (graph actions — only shown when the host wires them, i.e. Phase 3).
// Used by ExplorePage; kept standalone so the query graph can reuse it.

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import type { Note } from "../../shared/types";
import { renderMarkdown } from "../lib/markdown";
import { useMarkdown } from "../lib/useMarkdown";
import { Spinner, NoteTypeIcon, typeLabel } from "./ui";
import { XIcon, ArrowLeftIcon, LinkIcon, GraphIcon, PencilIcon } from "./Icons";

export interface PreviewDrawerProps {
  /** Note id to preview, or null to close. */
  noteId: string | null;
  onClose: () => void;
  /** All note titles (lowercased) for wikilink resolution in the body. */
  knownTitles: Set<string>;
  /** Graph actions — omit to hide (e.g. Phase 2 has no graph yet). */
  onExpand?: (id: string) => void;
  onCenter?: (id: string) => void;
  /** When true, the Expand action reads as "Collapse" (node already open). */
  isExpanded?: boolean;
  /** Following a wikilink inside the preview opens that note in the drawer. */
  onOpenNote?: (id: string) => void;
}

export function PreviewDrawer({
  noteId,
  onClose,
  knownTitles,
  onExpand,
  onCenter,
  isExpanded,
  onOpenNote,
}: PreviewDrawerProps) {
  const nav = useNavigate();
  const [note, setNote] = useState<Note | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!noteId) {
      setNote(null);
      return;
    }
    setLoading(true);
    setNote(null);
    api
      .getNote(noteId)
      .then(setNote)
      .catch(() => setNote(null))
      .finally(() => setLoading(false));
  }, [noteId]);

  // Esc closes the drawer.
  useEffect(() => {
    if (!noteId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [noteId, onClose]);

  const rendered = useMemo(
    () => (note ? renderMarkdown(note.body, knownTitles) : ""),
    [note, knownTitles]
  );

  const bodyRef = useRef<HTMLDivElement>(null);
  const { onClick: onBodyClick } = useMarkdown({
    ref: bodyRef,
    knownTitles,
    rendered,
    onOpenNote: (openId) => (onOpenNote ? onOpenNote(openId) : nav(`/note/${encodeURIComponent(openId)}`)),
    extraDeps: [note?.id],
  });

  if (!noteId) return null;

  return (
    <div className="absolute inset-0 z-30 flex justify-end" role="dialog" aria-modal="true">
      {/* Scrim */}
      <div className="absolute inset-0 bg-ink/15 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />

      {/* Panel */}
      <aside className="relative h-full w-full max-w-md bg-card border-l border-line shadow-soft-lg flex flex-col animate-slide-in-right">
        {/* Header */}
        <div className="shrink-0 flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b border-line">
          <div className="min-w-0">
            {note && (
              <div className="flex items-center gap-2 mb-1">
                <NoteTypeIcon type={note.type} className="text-ink-faint" />
                <span className="text-[0.7rem] font-medium text-ink-faint uppercase tracking-wide">
                  {typeLabel(note.type)}
                </span>
              </div>
            )}
            <h3 className="font-serif text-[1.3rem] font-semibold text-ink leading-snug truncate">
              {note?.title || "Loading…"}
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close preview"
            className="shrink-0 -mr-1 p-1.5 rounded-lg text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
          >
            <XIcon size={19} />
          </button>
        </div>

        {/* Actions */}
        <div className="shrink-0 flex flex-wrap items-center gap-2 px-5 py-3 border-b border-line bg-paper-100/50">
          <button
            onClick={() => nav(`/note/${encodeURIComponent(noteId)}`)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent bg-accent-faint px-3 py-1.5 rounded-lg hover:bg-accent-soft transition-colors"
          >
            <PencilIcon size={15} /> Open note
          </button>
          {onExpand && (
            <button
              onClick={() => onExpand(noteId)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-soft bg-paper-200 px-3 py-1.5 rounded-lg hover:text-ink hover:bg-paper-300 transition-colors"
            >
              <GraphIcon size={15} /> {isExpanded ? "Collapse here" : "Expand from here"}
            </button>
          )}
          {onCenter && (
            <button
              onClick={() => onCenter(noteId)}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-soft bg-paper-200 px-3 py-1.5 rounded-lg hover:text-ink hover:bg-paper-300 transition-colors"
            >
              <ArrowLeftIcon size={15} className="rotate-180" /> Center here
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading && (
            <div className="flex items-center gap-2 text-ink-soft text-sm py-6">
              <Spinner size={16} /> Opening…
            </div>
          )}
          {note && (
            <>
              <div
                ref={bodyRef}
                className="prose-note text-[0.95rem]"
                onClick={onBodyClick}
                dangerouslySetInnerHTML={{ __html: rendered }}
              />

              {/* Backlinks */}
              {note.backlinks.length > 0 && (
                <div className="mt-6 pt-5 border-t border-line">
                  <h4 className="flex items-center gap-1.5 text-[0.8rem] font-semibold text-ink-soft uppercase tracking-wide mb-2.5">
                    <LinkIcon size={14} /> Mentioned in {note.backlinks.length}
                  </h4>
                  <div className="space-y-1.5">
                    {note.backlinks.map((b) => (
                      <button
                        key={b.id}
                        onClick={() => (onOpenNote ? onOpenNote(b.id) : nav(`/note/${encodeURIComponent(b.id)}`))}
                        className="block w-full text-left px-3 py-2 rounded-lg hover:bg-paper-200 transition-colors"
                      >
                        <span className="text-[0.9rem] font-medium text-ink">{b.title}</span>
                        {b.context && (
                          <span className="block text-[0.78rem] text-ink-faint truncate mt-0.5">{b.context}</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
