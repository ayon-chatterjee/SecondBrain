import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { projectColor } from "../lib/projectColors";
import { PlusIcon, NotesIcon } from "./Icons";
import { Button, useToast } from "./ui";

interface Project {
  name: string;
  count: number;
  isInbox: boolean;
}

interface Template {
  id: string;
  title: string;
}

/**
 * "New note" button. The main button makes a blank note in Inbox (one click for
 * the common case). The caret opens a menu to pick a starting template
 * (Daily / Meeting / Idea / …) or a project to file the new note into.
 */
export function NewNoteButton({
  variant = "primary",
  className = "",
}: {
  variant?: "primary" | "soft";
  className?: string;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    api.projects().then((r) => setProjects(r.projects)).catch(() => {});
    api.templates().then((r) => setTemplates(r.templates)).catch(() => {});
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const create = async (folder: string) => {
    setOpen(false);
    try {
      const r = await api.createNote({ title: "Untitled note", folder });
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't create the note.", "err");
    }
  };

  const createFromTemplate = async (t: Template) => {
    setOpen(false);
    try {
      const r = await api.createFromTemplate({ templateId: t.id, title: t.title });
      toast.push(`Started a note from “${t.title}”`, "ok");
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't start from that template.", "err");
    }
  };

  const targets = projects.filter((p) => p.name !== "Clippings");

  return (
    <div className="relative inline-flex" ref={ref}>
      <Button variant={variant} onClick={() => create("")} className={`rounded-r-none ${className}`}>
        <PlusIcon size={16} /> New note
      </Button>
      <button
        onClick={() => setOpen((o) => !o)}
        title="Start from a template, or choose a project"
        aria-label="New-note options"
        className={`rounded-xl rounded-l-none border-l px-2 flex items-center transition-all active:scale-[0.98] ${
          variant === "primary"
            ? "bg-accent text-white hover:bg-accent-hover border-white/25"
            : "bg-accent-faint text-accent hover:bg-accent-soft border-accent-soft"
        }`}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-40 w-60 bg-card rounded-xl border border-line shadow-soft-lg overflow-hidden animate-fade-in">
          <div className="max-h-80 overflow-y-auto py-0.5">
            {/* Templates */}
            {templates.length > 0 && (
              <>
                <div className="px-3 pt-2.5 pb-1.5 text-[0.68rem] font-semibold text-ink-faint uppercase tracking-wide">
                  Start from a template
                </div>
                <button
                  onClick={() => create("")}
                  className="w-full text-left px-3 py-2 flex items-center gap-2.5 text-sm hover:bg-paper-200 transition-colors"
                >
                  <NotesIcon size={15} className="text-ink-faint shrink-0" />
                  <span className="flex-1 truncate text-ink">Blank note</span>
                </button>
                {templates.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => createFromTemplate(t)}
                    className="w-full text-left px-3 py-2 flex items-center gap-2.5 text-sm hover:bg-paper-200 transition-colors"
                  >
                    <NotesIcon size={15} className="text-accent shrink-0" />
                    <span className="flex-1 truncate text-ink">{t.title}</span>
                  </button>
                ))}
                <div className="my-1 border-t border-line" />
              </>
            )}

            {/* Projects */}
            <div className="px-3 pt-1.5 pb-1.5 text-[0.68rem] font-semibold text-ink-faint uppercase tracking-wide">
              New note in…
            </div>
            {targets.map((p) => (
              <button
                key={p.name}
                onClick={() => create(p.isInbox ? "" : p.name)}
                className="w-full text-left px-3 py-2 flex items-center gap-2.5 text-sm hover:bg-paper-200 transition-colors"
              >
                <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: projectColor(p.name) }} />
                <span className="flex-1 truncate text-ink">{p.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
