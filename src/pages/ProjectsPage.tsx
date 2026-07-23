import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import type { NoteMeta } from "../../shared/types";
import { Button, Card, NoteTypeIcon, typeLabel, useToast } from "../components/ui";
import { PlusIcon, FolderIcon, LinkIcon, ArrowLeftIcon, NotesIcon } from "../components/Icons";
import { projectColor, projectOf } from "../lib/projectColors";

interface Project {
  name: string;
  count: number;
  isInbox: boolean;
}

export default function ProjectsPage() {
  const nav = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const active = params.get("p"); // when set, we're viewing one project's notes

  const [projects, setProjects] = useState<Project[]>([]);
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const refresh = () => {
    Promise.all([api.projects(), api.listNotes()])
      .then(([p, n]) => {
        setProjects(p.projects);
        setNotes(n.notes);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };
  useEffect(refresh, []);

  const createProject = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const r = await api.createProject(name);
      toast.push(`Created project “${r.name}”`, "ok");
      setNewName("");
      setCreating(false);
      // Optimistically show the new (empty) project right away, then reconcile
      // with the server so it's confirmed and correctly sorted.
      setProjects((prev) =>
        prev.some((p) => p.name === r.name)
          ? prev
          : [...prev, { name: r.name, count: 0, isInbox: false }].sort((a, b) =>
              a.isInbox ? -1 : b.isInbox ? 1 : a.name.localeCompare(b.name)
            )
      );
      refresh();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't create the project.", "err");
    }
  };

  const newNoteIn = async (project: Project) => {
    try {
      const folder = project.isInbox ? "" : project.name;
      const r = await api.createNote({ title: "Untitled note", folder });
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't create the note.", "err");
    }
  };

  // Notes belonging to the active project.
  const projectNotes = useMemo(() => {
    if (!active) return [];
    return notes
      .filter((n) => projectOf(n.folder) === active && projectOf(n.folder) !== "Clippings")
      .sort((a, b) => (b.modified || "").localeCompare(a.modified || ""));
  }, [active, notes]);

  // ---- Single project view ----
  if (active) {
    const proj = projects.find((p) => p.name === active);
    return (
      <div className="h-full overflow-y-auto">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 py-8 sm:py-10 animate-fade-up">
          <button
            onClick={() => setParams({})}
            className="flex items-center gap-1.5 text-sm font-medium text-ink-soft hover:text-ink transition-colors mb-5"
          >
            <ArrowLeftIcon size={17} /> All projects
          </button>
          <div className="flex flex-wrap items-end justify-between gap-4 mb-7">
            <div className="flex items-center gap-3">
              <span className="h-4 w-4 rounded-full shrink-0" style={{ background: projectColor(active) }} />
              <div>
                <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">{active}</h1>
                <p className="text-ink-soft mt-0.5">
                  {projectNotes.length} note{projectNotes.length === 1 ? "" : "s"}
                  {proj?.isInbox ? " · notes not filed into a project" : ""}
                </p>
              </div>
            </div>
            <Button onClick={() => proj && newNoteIn(proj)}>
              <PlusIcon size={16} /> New note here
            </Button>
          </div>

          {projectNotes.length === 0 ? (
            <Card className="p-12 text-center">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-accent-faint flex items-center justify-center mb-4">
                <NotesIcon className="text-accent" size={26} />
              </div>
              <h3 className="font-semibold text-ink text-lg mb-1">No notes here yet</h3>
              <p className="text-ink-soft text-sm max-w-sm mx-auto mb-5">
                Start a note in this project, or move an existing note here from its editor.
              </p>
              {proj && (
                <Button onClick={() => newNoteIn(proj)}>
                  <PlusIcon size={16} /> New note here
                </Button>
              )}
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {projectNotes.map((n) => (
                <Card key={n.id} hover onClick={() => nav(`/note/${encodeURIComponent(n.id)}`)} className="p-5 flex flex-col">
                  <div className="flex items-center gap-2 mb-2.5">
                    <NoteTypeIcon type={n.type} className="text-ink-faint" />
                    <span className="text-[0.72rem] font-medium text-ink-faint uppercase tracking-wide">
                      {typeLabel(n.type)}
                    </span>
                  </div>
                  <h3 className="font-serif text-[1.15rem] font-semibold text-ink leading-snug line-clamp-2 mb-2">
                    {n.title}
                  </h3>
                  <div className="flex items-center gap-3 text-[0.78rem] text-ink-faint mt-auto pt-1">
                    <span>{n.wordCount} words</span>
                    {n.outlinks.length > 0 && (
                      <span className="flex items-center gap-1">
                        <LinkIcon size={12} /> {n.outlinks.length}
                      </span>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ---- All projects grid ----
  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-5 sm:px-8 py-8 sm:py-10 animate-fade-up">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-2">
          <div>
            <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">Projects</h1>
            <p className="text-ink-soft mt-0.5">
              Separate spaces for your work — but your graph still connects everything across them.
            </p>
          </div>
          {!creating && (
            <Button onClick={() => setCreating(true)}>
              <PlusIcon size={16} /> New project
            </Button>
          )}
        </div>

        {creating && (
          <Card className="p-4 mb-6 mt-4 flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
            <div className="flex-1 flex items-center gap-2.5 bg-paper-100 rounded-xl border border-line px-3.5 py-2.5 focus-within:border-accent-soft transition-colors">
              <FolderIcon className="text-ink-faint shrink-0" size={17} />
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") createProject();
                  if (e.key === "Escape") {
                    setCreating(false);
                    setNewName("");
                  }
                }}
                placeholder="Project name…"
                className="flex-1 bg-transparent outline-none text-[0.95rem] text-ink placeholder:text-ink-faint min-w-0"
              />
            </div>
            <Button onClick={createProject} disabled={!newName.trim()} className="shrink-0">
              Create
            </Button>
            <Button variant="ghost" onClick={() => { setCreating(false); setNewName(""); }} className="shrink-0">
              Cancel
            </Button>
          </Card>
        )}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-32 rounded-2xl skeleton" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-6">
            {projects.map((p) => (
              <Card key={p.name} className="p-5 flex flex-col group">
                <button onClick={() => setParams({ p: p.name })} className="text-left flex-1">
                  <div className="flex items-center gap-2.5 mb-2">
                    <span className="h-3.5 w-3.5 rounded-full shrink-0" style={{ background: projectColor(p.name) }} />
                    <h3 className="font-serif text-[1.25rem] font-semibold text-ink leading-snug truncate">
                      {p.name}
                    </h3>
                  </div>
                  <p className="text-[0.82rem] text-ink-faint">
                    {p.count} note{p.count === 1 ? "" : "s"}
                    {p.isInbox ? " · not filed into a project" : ""}
                  </p>
                </button>
                <div className="flex items-center gap-2 mt-4 pt-3 border-t border-line">
                  <button
                    onClick={() => setParams({ p: p.name })}
                    className="text-[0.8rem] font-semibold text-accent hover:text-accent-hover"
                  >
                    View notes →
                  </button>
                  <button
                    onClick={() => newNoteIn(p)}
                    className="ml-auto inline-flex items-center gap-1 text-[0.8rem] font-semibold text-ink-soft hover:text-accent transition-colors"
                  >
                    <PlusIcon size={13} /> New note
                  </button>
                </div>
              </Card>
            ))}
          </div>
        )}

        {!loading && projects.length <= 1 && (
          <p className="text-[0.85rem] text-ink-faint mt-6 max-w-lg">
            Tip: create a project to group related notes. Notes you haven't filed live in{" "}
            <span className="font-medium text-ink-soft">Inbox</span>, and everything stays connected in your{" "}
            <button onClick={() => nav("/graph")} className="text-accent font-medium hover:underline">
              graph
            </button>
            .
          </p>
        )}
      </div>
    </div>
  );
}
