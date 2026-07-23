// Version history modal — lists snapshots from data/history/, previews the
// selected one (rendered markdown), and restores it (non-destructive: the
// server snapshots the current version before saving the old one back).

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { renderMarkdown } from "../lib/markdown";
import { Button, Spinner, useToast } from "./ui";
import { XIcon, HistoryIcon } from "./Icons";

interface Entry {
  ts: number;
  iso: string;
  bytes: number;
  preview: string;
}

function relTime(ts: number): string {
  const d = new Date(ts);
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function HistoryModal({
  noteId,
  knownTitles,
  onClose,
  onRestored,
}: {
  noteId: string;
  knownTitles: Set<string>;
  onClose: () => void;
  onRestored: () => void;
}) {
  const toast = useToast();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [content, setContent] = useState<string>("");
  const [loadingBody, setLoadingBody] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api
      .history(noteId)
      .then((r) => {
        setEntries(r.entries);
        if (r.entries[0]) setSelected(r.entries[0].ts);
      })
      .catch(() => setEntries([]));
  }, [noteId]);

  useEffect(() => {
    if (selected == null) return;
    setLoadingBody(true);
    api
      .historyEntry(noteId, selected)
      .then((r) => setContent(r.content))
      .catch(() => setContent(""))
      .finally(() => setLoadingBody(false));
  }, [noteId, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Render just the body (strip frontmatter) for the preview.
  const rendered = useMemo(() => {
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/^\s*\n/, "");
    return renderMarkdown(body, knownTitles);
  }, [content, knownTitles]);

  const restore = async () => {
    if (selected == null) return;
    setRestoring(true);
    try {
      await api.restoreHistory(noteId, selected);
      onRestored();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't restore that version.", "err");
      setRestoring(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-3xl h-[80vh] bg-card rounded-2xl border border-line shadow-soft-lg flex flex-col animate-fade-up overflow-hidden">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-line">
          <div className="flex items-center gap-2">
            <HistoryIcon size={18} className="text-ink-soft" />
            <h3 className="font-serif text-lg font-semibold text-ink">Version history</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
          >
            <XIcon size={19} />
          </button>
        </div>

        <div className="flex-1 flex min-h-0">
          {/* Snapshot list */}
          <div className="w-56 shrink-0 border-r border-line overflow-y-auto bg-paper-100/40">
            {entries === null ? (
              <div className="flex items-center gap-2 text-ink-soft text-sm p-4">
                <Spinner size={15} /> Loading…
              </div>
            ) : entries.length === 0 ? (
              <p className="text-[0.82rem] text-ink-faint p-4 leading-snug">
                No earlier versions yet. Each time you save, the previous version is kept here (up to 20).
              </p>
            ) : (
              <div className="py-1.5">
                {entries.map((e) => (
                  <button
                    key={e.ts}
                    onClick={() => setSelected(e.ts)}
                    className={`w-full text-left px-4 py-2.5 transition-colors ${
                      selected === e.ts ? "bg-accent-faint" : "hover:bg-paper-200"
                    }`}
                  >
                    <span
                      className={`block text-sm font-medium ${
                        selected === e.ts ? "text-accent" : "text-ink"
                      }`}
                    >
                      {relTime(e.ts)}
                    </span>
                    <span className="block text-[0.72rem] text-ink-faint truncate mt-0.5">
                      {e.preview || "(empty)"}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Preview */}
          <div className="flex-1 flex flex-col min-w-0">
            <div ref={previewRef} className="flex-1 overflow-y-auto px-6 py-5">
              {loadingBody ? (
                <div className="flex items-center gap-2 text-ink-soft text-sm">
                  <Spinner size={15} /> Loading…
                </div>
              ) : entries && entries.length > 0 ? (
                <div className="prose-note text-[0.95rem]" dangerouslySetInnerHTML={{ __html: rendered }} />
              ) : null}
            </div>
            {entries && entries.length > 0 && selected != null && (
              <div className="shrink-0 flex items-center justify-end gap-2 px-6 py-3.5 border-t border-line bg-paper-100/50">
                <Button variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button variant="primary" onClick={restore} disabled={restoring}>
                  {restoring ? <Spinner size={15} /> : null}
                  {restoring ? "Restoring…" : "Restore this version"}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
