// SuggestedLinks — the approval modal shown after any capture. Lists the notes
// the AI proposes linking to, each with a plain "why", as checkboxes. Approving
// inserts [[wikilinks]] into a "Related notes" section of the captured note.
//
// Self-contained + reused by later capture phases: hand it the captured note id,
// a title, the proposals, and callbacks. It owns its own apply call + toasts.

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { Button, Spinner, useToast } from "./ui";
import { XIcon, CheckIcon, LinkIcon } from "./Icons";

export interface SuggestedLink {
  noteId: string;
  title: string;
  why: string;
}

export function SuggestedLinks({
  noteId,
  noteTitle,
  links,
  onClose,
  onApplied,
}: {
  /** The captured note the approved links get written into. */
  noteId: string;
  /** The captured note's title (for the header). */
  noteTitle: string;
  links: SuggestedLink[];
  onClose: () => void;
  /** Called after links are applied (count added), so the caller can refresh. */
  onApplied?: (added: number) => void;
}) {
  const toast = useToast();
  // Pre-check everything — the common case is "yes, link these".
  const [checked, setChecked] = useState<Set<string>>(() => new Set(links.map((l) => l.title)));
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (title: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      next.has(title) ? next.delete(title) : next.add(title);
      return next;
    });
  };

  const count = checked.size;

  const apply = async () => {
    const targets = links.filter((l) => checked.has(l.title)).map((l) => ({ title: l.title }));
    if (!targets.length) {
      onClose();
      return;
    }
    setApplying(true);
    try {
      const r = await api.applyLinks(noteId, targets);
      if (r.ok) {
        toast.push(`Linked ${r.added ?? targets.length} note${(r.added ?? targets.length) === 1 ? "" : "s"}`, "ok");
        onApplied?.(r.added ?? targets.length);
        onClose();
      } else {
        toast.push(r.message || "Couldn't apply those links.", "err");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't apply those links.", "err");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <div className="relative bg-card rounded-2xl border border-line shadow-soft-lg w-full max-w-lg max-h-[80vh] flex flex-col animate-fade-up">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 p-5 border-b border-line">
          <div className="flex items-start gap-2.5">
            <LinkIcon className="text-accent mt-0.5 shrink-0" size={19} />
            <div>
              <h2 className="font-semibold text-ink text-[1.05rem] leading-tight">Connect this to your notes?</h2>
              <p className="text-sm text-ink-soft mt-0.5">
                We found notes related to <span className="text-ink font-medium">“{noteTitle}”</span>. Pick the
                ones to link — we'll add them to a “Related notes” section.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-ink-faint hover:text-ink rounded-lg p-1 hover:bg-paper-200 transition-colors shrink-0"
            title="Skip"
          >
            <XIcon size={18} />
          </button>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-3">
          {links.length === 0 ? (
            <p className="text-sm text-ink-faint text-center py-8 px-4">
              No closely related notes yet — as your vault grows, captures will start finding connections.
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {links.map((l) => {
                const on = checked.has(l.title);
                return (
                  <li key={l.noteId || l.title}>
                    <button
                      onClick={() => toggle(l.title)}
                      className={`w-full text-left flex items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors ${
                        on ? "border-accent-soft bg-accent-faint" : "border-line hover:bg-paper-200"
                      }`}
                    >
                      <span
                        className={`mt-0.5 shrink-0 w-[18px] h-[18px] rounded-md border flex items-center justify-center transition-colors ${
                          on ? "bg-accent border-accent text-white" : "border-line bg-card"
                        }`}
                      >
                        {on && <CheckIcon size={12} />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[0.95rem] text-ink font-medium truncate">{l.title}</span>
                        <span className="block text-[0.8rem] text-ink-faint mt-0.5">{l.why}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 p-4 border-t border-line">
          <Button variant="ghost" onClick={onClose} disabled={applying}>
            Skip
          </Button>
          <Button onClick={apply} disabled={applying || count === 0}>
            {applying ? <Spinner size={16} /> : <LinkIcon size={16} />}
            {applying ? "Linking…" : `Apply ${count} link${count === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
