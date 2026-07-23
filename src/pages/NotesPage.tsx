import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import type { NoteMeta } from "../../shared/types";
import { Button, Card, NoteTypeIcon, typeLabel, useToast } from "../components/ui";
import { NewNoteButton } from "../components/NewNoteButton";
import { PlusIcon, LinkIcon, FolderIcon, SearchIcon, NotesIcon, CheckIcon, TrashIcon, XIcon } from "../components/Icons";

type Sort = "recent" | "title" | "links";

export default function NotesPage() {
  const nav = useNavigate();
  const toast = useToast();
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<Sort>("recent");
  const [folder, setFolder] = useState<string>("all");
  const [tag, setTag] = useState<string>("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    api
      .listNotes()
      .then((r) => setNotes(r.notes))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const folders = useMemo(() => {
    const s = new Set<string>();
    notes.forEach((n) => n.folder && s.add(n.folder.split("/")[0]));
    return [...s].sort();
  }, [notes]);

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    notes.forEach((n) => n.tags.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  }, [notes]);

  const filtered = useMemo(() => {
    let list = notes.slice();
    if (folder !== "all") list = list.filter((n) => (folder === "root" ? !n.folder : n.folder.startsWith(folder)));
    if (tag !== "all") list = list.filter((n) => n.tags.includes(tag));
    if (q.trim()) {
      const ql = q.toLowerCase();
      list = list.filter((n) => n.title.toLowerCase().includes(ql));
    }
    list.sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "links") return b.outlinks.length - a.outlinks.length;
      return (b.modified || "").localeCompare(a.modified || "");
    });
    return list;
  }, [notes, folder, tag, q, sort]);

  const createNote = async () => {
    try {
      const r = await api.createNote({ title: "Untitled note" });
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't create the note.", "err");
    }
  };

  // ---- Select mode + bulk delete ----
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
    setConfirmDelete(false);
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  // Select-all operates on the *currently filtered* list, which is the least
  // surprising scope when filters are active.
  const filteredIds = useMemo(() => filtered.map((n) => n.id), [filtered]);
  const allSelected = filteredIds.length > 0 && filteredIds.every((id) => selected.has(id));
  const toggleAll = () => {
    setSelected((prev) => {
      if (filteredIds.every((id) => prev.has(id))) {
        const next = new Set(prev);
        filteredIds.forEach((id) => next.delete(id));
        return next;
      }
      return new Set([...prev, ...filteredIds]);
    });
  };

  const doBulkDelete = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    setDeleting(true);
    try {
      const r = await api.bulkDeleteNotes(ids);
      const gone = new Set(ids); // remove locally regardless (server returns failedIds)
      r.failedIds?.forEach((id) => gone.delete(id));
      setNotes((prev) => prev.filter((n) => !gone.has(n.id)));
      toast.push(
        r.failed > 0
          ? `Deleted ${r.deleted} note${r.deleted === 1 ? "" : "s"} · ${r.failed} couldn't be removed`
          : `Deleted ${r.deleted} note${r.deleted === 1 ? "" : "s"}`,
        r.failed > 0 ? "err" : "ok"
      );
      exitSelect();
    } catch {
      toast.push("Couldn't delete those notes.", "err");
    } finally {
      setDeleting(false);
    }
  };

  const selectedCount = selected.size;

  return (
    <div className="h-full overflow-y-auto">
    <div className="max-w-6xl mx-auto px-8 py-10 animate-fade-up">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-7">
        <div>
          <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight">All notes</h1>
          <p className="text-ink-soft mt-0.5">
            {notes.length} note{notes.length === 1 ? "" : "s"} in your collection
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {selectMode ? (
            <Button variant="ghost" onClick={exitSelect}>
              <XIcon size={16} /> Done
            </Button>
          ) : (
            notes.length > 0 && (
              <Button variant="ghost" onClick={() => setSelectMode(true)}>
                <CheckIcon size={16} /> Select
              </Button>
            )
          )}
          <NewNoteButton />
        </div>
      </div>

      {/* Selection toolbar */}
      {selectMode && (
        <div className="flex flex-wrap items-center gap-3 mb-6 bg-accent-faint border border-accent-soft rounded-2xl px-4 py-3">
          <button
            onClick={toggleAll}
            className="inline-flex items-center gap-2 text-sm font-medium text-ink hover:text-accent transition-colors"
          >
            <span
              className={`h-4.5 w-4.5 rounded-[5px] border flex items-center justify-center transition-colors ${
                allSelected ? "bg-accent border-accent text-white" : "border-line bg-card"
              }`}
              style={{ height: "1.1rem", width: "1.1rem" }}
            >
              {allSelected && <CheckIcon size={12} />}
            </span>
            {allSelected ? "Clear all" : "Select all"}
            <span className="text-ink-faint font-normal">({filtered.length} shown)</span>
          </button>
          <span className="text-ink-soft text-sm">
            {selectedCount} selected
          </span>
          <div className="ml-auto">
            <Button
              onClick={() => setConfirmDelete(true)}
              disabled={selectedCount === 0}
              className="!bg-red-600 hover:!bg-red-700 !text-white disabled:!opacity-40"
            >
              <TrashIcon size={15} /> Delete {selectedCount > 0 ? selectedCount : ""}
            </Button>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <div className="flex items-center gap-2 bg-card rounded-xl border border-line shadow-card px-3.5 py-2 flex-1 min-w-[200px] max-w-sm">
          <SearchIcon className="text-ink-faint" size={17} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter by title…"
            className="bg-transparent outline-none text-sm text-ink placeholder:text-ink-faint flex-1"
          />
        </div>
        <Segmented
          value={sort}
          onChange={(v) => setSort(v as Sort)}
          options={[
            { value: "recent", label: "Recent" },
            { value: "title", label: "A–Z" },
            { value: "links", label: "Most linked" },
          ]}
        />
      </div>

      {/* Folder + tag chips */}
      {(folders.length > 0 || tags.length > 0) && (
        <div className="flex flex-wrap gap-2 mb-7">
          <Chip active={folder === "all" && tag === "all"} onClick={() => { setFolder("all"); setTag("all"); }}>
            Everything
          </Chip>
          {folders.map((f) => (
            <Chip key={f} active={folder === f} onClick={() => { setFolder(folder === f ? "all" : f); setTag("all"); }}>
              <FolderIcon size={13} /> {f}
            </Chip>
          ))}
          {tags.map(([t, c]) => (
            <Chip key={t} active={tag === t} onClick={() => { setTag(tag === t ? "all" : t); setFolder("all"); }}>
              #{t} <span className="opacity-50">{c}</span>
            </Chip>
          ))}
        </div>
      )}

      {/* Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-36 rounded-2xl skeleton" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card className="p-12 text-center">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-accent-faint flex items-center justify-center mb-4">
            <NotesIcon className="text-accent" size={26} />
          </div>
          <h3 className="font-semibold text-ink text-lg mb-1">
            {notes.length === 0 ? "No notes yet" : "Nothing matches those filters"}
          </h3>
          <p className="text-ink-soft text-sm max-w-sm mx-auto mb-5">
            {notes.length === 0
              ? "Write your first note or capture a link from the Home page."
              : "Try clearing a filter to see more."}
          </p>
          {notes.length === 0 && (
            <Button onClick={createNote}>
              <PlusIcon size={16} /> Write a note
            </Button>
          )}
        </Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((n) => {
            const isSel = selected.has(n.id);
            return (
            <Card
              key={n.id}
              hover
              onClick={() => (selectMode ? toggleOne(n.id) : nav(`/note/${encodeURIComponent(n.id)}`))}
              className={`p-5 flex flex-col relative transition-shadow ${
                selectMode && isSel ? "ring-2 ring-accent" : ""
              }`}
            >
              {selectMode && (
                <span
                  className={`absolute top-3.5 right-3.5 h-5 w-5 rounded-[6px] border flex items-center justify-center transition-colors ${
                    isSel ? "bg-accent border-accent text-white" : "border-line bg-card"
                  }`}
                >
                  {isSel && <CheckIcon size={13} />}
                </span>
              )}
              <div className="flex items-center gap-2 mb-2.5">
                <NoteTypeIcon type={n.type} className="text-ink-faint" />
                <span className="text-[0.72rem] font-medium text-ink-faint uppercase tracking-wide">
                  {typeLabel(n.type)}
                </span>
                {n.folder && (
                  <span className="text-[0.72rem] text-ink-faint flex items-center gap-1 ml-auto">
                    <FolderIcon size={12} /> {n.folder.split("/")[0]}
                  </span>
                )}
              </div>
              <h3 className="font-serif text-[1.15rem] font-semibold text-ink leading-snug line-clamp-2 mb-2">
                {n.title}
              </h3>
              {n.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {n.tags.slice(0, 3).map((t) => (
                    <span key={t} className="text-[0.68rem] text-accent bg-accent-faint px-2 py-0.5 rounded-md">
                      #{t}
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-3 text-[0.78rem] text-ink-faint mt-auto pt-1">
                <span>{n.wordCount} words</span>
                {n.outlinks.length > 0 && (
                  <span className="flex items-center gap-1">
                    <LinkIcon size={12} /> {n.outlinks.length} link{n.outlinks.length === 1 ? "" : "s"}
                  </span>
                )}
              </div>
            </Card>
            );
          })}
        </div>
      )}

      {/* Confirm bulk-delete dialog */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 backdrop-blur-sm px-4 animate-fade-up"
          onClick={() => !deleting && setConfirmDelete(false)}
        >
          <Card className="p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-3">
              <div className="w-11 h-11 rounded-2xl bg-red-100 flex items-center justify-center shrink-0">
                <TrashIcon className="text-red-600" size={22} />
              </div>
              <div>
                <h3 className="font-serif text-xl font-semibold text-ink">
                  Delete {selectedCount} note{selectedCount === 1 ? "" : "s"}?
                </h3>
                <p className="text-ink-soft text-sm mt-0.5">This can't be undone.</p>
              </div>
            </div>
            <p className="text-ink-soft text-sm mb-5">
              The selected note{selectedCount === 1 ? "" : "s"} will be removed from your vault and
              your graph. Any links pointing to {selectedCount === 1 ? "it" : "them"} will become
              plain text.
            </p>
            <div className="flex justify-end gap-2.5">
              <Button variant="ghost" onClick={() => setConfirmDelete(false)} disabled={deleting}>
                Cancel
              </Button>
              <Button
                onClick={doBulkDelete}
                disabled={deleting}
                className="!bg-red-600 hover:!bg-red-700 !text-white"
              >
                {deleting ? "Deleting…" : `Delete ${selectedCount}`}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
    </div>
  );
}

function Segmented({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="inline-flex bg-paper-200 rounded-xl p-1 border border-line">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 rounded-lg text-[0.82rem] font-medium transition-all ${
            value === o.value ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Chip({
  children,
  active,
  onClick,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[0.82rem] font-medium border transition-all ${
        active
          ? "bg-accent text-white border-accent"
          : "bg-card text-ink-soft border-line hover:border-accent-soft hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
