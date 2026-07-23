import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { projectColor } from "../lib/projectColors";
import { FolderIcon, PlusIcon, CheckIcon } from "./Icons";
import { useToast } from "./ui";

interface Project {
  name: string;
  count: number;
  isInbox: boolean;
}

/**
 * A small pill near the note title showing which project the note is in, with a
 * dropdown to move it to another project (or Inbox), and to spin up a new one.
 */
export function ProjectChip({ current, onMove }: { current: string; onMove: (folder: string) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    api.projects().then((r) => setProjects(r.projects)).catch(() => {});
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setAdding(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const pick = (name: string) => {
    setOpen(false);
    setAdding(false);
    if (name !== current) onMove(name);
  };

  const createAndMove = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const r = await api.createProject(name);
      setNewName("");
      setAdding(false);
      setOpen(false);
      onMove(r.name);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't create the project.", "err");
    }
  };

  // "Clippings" is a shared space, not a project — never offered as a target,
  // but shown as the current label if that's where the note lives.
  const targets = projects.filter((p) => p.name !== "Clippings");

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        title="Which project this note is in — click to move it"
        className="inline-flex items-center gap-1.5 text-[0.82rem] font-medium text-ink-soft bg-paper-200 hover:bg-paper-300 border border-line px-3 py-1.5 rounded-lg transition-colors"
      >
        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: projectColor(current) }} />
        {current}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="text-ink-faint">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1.5 z-40 w-56 bg-card rounded-xl border border-line shadow-soft-lg overflow-hidden animate-fade-in">
          <div className="px-3 pt-2.5 pb-1.5 text-[0.68rem] font-semibold text-ink-faint uppercase tracking-wide">
            Move to project
          </div>
          <div className="max-h-64 overflow-y-auto py-0.5">
            {targets.map((p) => (
              <button
                key={p.name}
                onClick={() => pick(p.name)}
                className="w-full text-left px-3 py-2 flex items-center gap-2.5 text-sm hover:bg-paper-200 transition-colors"
              >
                <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: projectColor(p.name) }} />
                <span className="flex-1 truncate text-ink">{p.name}</span>
                {p.name === current ? (
                  <CheckIcon size={15} className="text-accent" />
                ) : (
                  <span className="text-[0.72rem] text-ink-faint">{p.count}</span>
                )}
              </button>
            ))}
          </div>

          <div className="border-t border-line">
            {adding ? (
              <div className="p-2 flex items-center gap-1.5">
                <FolderIcon size={15} className="text-ink-faint shrink-0" />
                <input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") createAndMove();
                    if (e.key === "Escape") { setAdding(false); setNewName(""); }
                  }}
                  placeholder="New project name…"
                  className="flex-1 bg-paper-100 rounded-lg border border-line px-2 py-1.5 text-sm text-ink outline-none focus:border-accent-soft min-w-0"
                />
                <button
                  onClick={createAndMove}
                  disabled={!newName.trim()}
                  className="text-[0.78rem] font-semibold text-accent px-2 py-1 disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            ) : (
              <button
                onClick={() => setAdding(true)}
                className="w-full text-left px-3 py-2.5 flex items-center gap-2 text-sm font-medium text-accent hover:bg-accent-faint transition-colors"
              >
                <PlusIcon size={15} /> New project…
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
