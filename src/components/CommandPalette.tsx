import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { useToast } from "./ui";
import {
  SearchIcon,
  PlusIcon,
  TodayIcon,
  MicIcon,
  SparkIcon,
  LinkIcon,
  FolderIcon,
  GraphIcon,
  HomeIcon,
  SettingsIcon,
  ExportIcon,
  NotesIcon,
  EyeIcon,
  CommandIcon,
  InsightsIcon,
  CalendarIcon,
  HistoryIcon,
  CheckIcon,
  ListIcon,
} from "./Icons";
import { fireEditorAction, isOnEditor, onOpenPalette, openQuickCapture, type EditorAction } from "../lib/commandBus";
import type { NoteMeta } from "../../shared/types";

type IconCmp = (p: { size?: number; className?: string }) => JSX.Element;

interface Command {
  id: string;
  label: string;
  hint?: string;
  Icon: IconCmp;
  keywords?: string;
  editorOnly?: boolean; // only useful while editing a note
  run: () => void;
}

/** Subsequence fuzzy match + light scoring (contiguous / word-start bonuses). */
function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let ti = 0;
  let score = 0;
  let prevMatch = -2;
  let firstIdx = -1;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    const found = t.indexOf(ch, ti);
    if (found === -1) return null;
    if (firstIdx === -1) firstIdx = found;
    if (found === prevMatch + 1) score += 3; // contiguous
    if (found === 0 || /[\s\-/_.]/.test(t[found - 1])) score += 2; // word start
    score += 1;
    prevMatch = found;
    ti = found + 1;
  }
  // Prefer earlier first-match and shorter targets.
  score -= firstIdx * 0.1;
  score -= t.length * 0.02;
  return score;
}

export function CommandPalette() {
  const nav = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQ("");
    setActive(0);
  }, []);

  const show = useCallback(
    (initial?: string) => {
      setQ(initial ?? "");
      setActive(0);
      setOpen(true);
      // Notes are loaded fresh each open so recent order is current.
      api.listNotes().then((r) => setNotes(r.notes)).catch(() => {});
    },
    []
  );

  // Global hotkeys: ⌘K / ⌘P palette · ⌘N new note · ⌘E toggle mode · ⌘S save.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;
      const k = e.key.toLowerCase();
      if (k === "k" || k === "p") {
        e.preventDefault();
        open ? close() : show("");
        return;
      }
      if (k === "n") {
        e.preventDefault();
        void newNote();
        return;
      }
      if (k === "e") {
        if (isOnEditor()) {
          e.preventDefault();
          fireEditorAction("toggle-mode");
        }
        return;
      }
      if (k === "s") {
        if (isOnEditor()) {
          e.preventDefault();
          fireEditorAction("save");
        }
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, close, show]);

  // Let any mouse affordance open the palette.
  useEffect(() => onOpenPalette((initial) => show(initial)), [show]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const newNote = useCallback(async () => {
    try {
      const r = await api.createNote({ title: "Untitled note" });
      close();
      nav(`/note/${encodeURIComponent(r.note.id)}`);
    } catch {
      toast.push("Couldn't create the note.", "err");
    }
  }, [nav, close, toast]);

  const openDaily = useCallback(async () => {
    try {
      const r = await api.daily();
      close();
      nav(`/note/${encodeURIComponent(r.id)}`);
    } catch {
      toast.push("Couldn't open today's note.", "err");
    }
  }, [nav, close, toast]);

  const rebuildIndex = useCallback(async () => {
    close();
    toast.push("Rebuilding the knowledge index…", "info");
    try {
      const r = await api.reindexKnowledge();
      toast.push(r.message || (r.ok ? "Index rebuilding." : "Couldn't rebuild."), r.ok ? "ok" : "info");
    } catch {
      toast.push("Couldn't start a rebuild.", "err");
    }
  }, [close, toast]);

  const exportNotebookLM = useCallback(async () => {
    close();
    toast.push("Bundling your notes for NotebookLM…", "info");
    try {
      const r = await api.exportNotebookLM();
      toast.push(`Exported ${r.fileCount} files from ${r.noteCount} notes.`, "ok");
      nav("/notebooklm");
    } catch {
      toast.push("Couldn't export.", "err");
    }
  }, [close, nav, toast]);

  const generateWeekly = useCallback(async () => {
    close();
    toast.push("Writing your weekly report…", "info");
    try {
      const r = await api.intelReport("week");
      if (r.ok && r.report) {
        const id = r.report.id;
        toast.push("Your weekly report is ready.", "ok", {
          action: { label: "Open note", onClick: () => nav(`/note/${encodeURIComponent(id)}`) },
        });
      } else {
        toast.push(r.error || "Couldn't generate the report — is an AI key set?", "info");
      }
    } catch {
      toast.push("Couldn't generate the report — is an AI key set?", "info");
    }
  }, [close, nav, toast]);

  const editorCmd = useCallback(
    (action: EditorAction, label: string) => () => {
      close();
      if (!isOnEditor()) {
        toast.push(`Open a note first to ${label.toLowerCase()}.`, "info");
        return;
      }
      const handled = fireEditorAction(action);
      if (!handled) toast.push("That isn't available right now.", "info");
    },
    [close, toast]
  );

  const commands: Command[] = useMemo(
    () => [
      { id: "quick-capture", label: "Quick capture", Icon: SparkIcon, keywords: "paste link text image clip capture save", run: () => { close(); openQuickCapture(); } },
      { id: "new-note", label: "New note", hint: "⌘N", Icon: PlusIcon, keywords: "create write", run: newNote },
      { id: "daily", label: "Daily note", hint: "Today", Icon: TodayIcon, keywords: "today journal", run: openDaily },
      { id: "dictate", label: "Dictate", Icon: MicIcon, keywords: "voice speak record", editorOnly: true, run: editorCmd("dictate", "Dictate") },
      { id: "format", label: "Format note", Icon: SparkIcon, keywords: "tidy structure ai", editorOnly: true, run: editorCmd("format", "Format") },
      { id: "insert-link", label: "Insert from link", Icon: LinkIcon, keywords: "web youtube capture", editorOnly: true, run: editorCmd("insert-link", "Insert from link") },
      { id: "move-project", label: "Move to project", Icon: FolderIcon, keywords: "file folder", editorOnly: true, run: editorCmd("move-project", "Move to project") },
      { id: "make-flashcards", label: "Make flashcards", Icon: SparkIcon, keywords: "study cards learn quiz spaced repetition", editorOnly: true, run: editorCmd("make-flashcards", "Make flashcards") },
      { id: "quiz-me", label: "Quiz me", Icon: ListIcon, keywords: "study test mcq questions", editorOnly: true, run: editorCmd("quiz-me", "Quiz me") },
      { id: "find-gaps", label: "Find gaps", Icon: SearchIcon, keywords: "analyze knowledge missing gaps intelligence", editorOnly: true, run: editorCmd("find-gaps", "Find gaps") },
      { id: "find-contradictions", label: "Find contradictions", Icon: SparkIcon, keywords: "analyze conflict disagree intelligence", editorOnly: true, run: editorCmd("find-contradictions", "Find contradictions") },
      { id: "compare-with", label: "Compare with…", Icon: LinkIcon, keywords: "analyze diff versus intelligence", editorOnly: true, run: editorCmd("compare-with", "Compare with") },
      { id: "learning-path", label: "Build a learning path", Icon: ListIcon, keywords: "analyze study plan order intelligence", editorOnly: true, run: editorCmd("learning-path", "Build a learning path") },
      { id: "toggle-mode", label: "Toggle Write / Read", hint: "⌘E", Icon: EyeIcon, keywords: "preview edit mode", editorOnly: true, run: editorCmd("toggle-mode", "Toggle mode") },
      { id: "open-graph", label: "Open Graph", Icon: GraphIcon, keywords: "map connections", run: () => { close(); nav("/graph"); } },
      { id: "open-insights", label: "Open Insights", Icon: InsightsIcon, keywords: "dashboard reports review memories stats", run: () => { close(); nav("/insights"); } },
      { id: "open-study", label: "Study", Icon: HistoryIcon, keywords: "review flashcards cards spaced repetition quiz learn", run: () => { close(); nav("/study"); } },
      { id: "review-flashcards", label: "Review flashcards", Icon: CheckIcon, keywords: "study due cards spaced repetition", run: () => { close(); nav("/study"); } },
      { id: "gen-weekly", label: "Generate weekly report", Icon: SparkIcon, keywords: "insights review summary week", run: generateWeekly },
      { id: "on-this-day", label: "On this day", Icon: CalendarIcon, keywords: "memories insights past anniversary", run: () => { close(); nav("/insights"); } },
      { id: "open-explore", label: "Open Explore", hint: "Home", Icon: HomeIcon, keywords: "search home", run: () => { close(); nav("/"); } },
      { id: "open-settings", label: "Open Settings", Icon: SettingsIcon, keywords: "config preferences key", run: () => { close(); nav("/settings"); } },
      { id: "export-nlm", label: "Export to NotebookLM", Icon: ExportIcon, keywords: "notebook google share", run: exportNotebookLM },
      { id: "rebuild", label: "Rebuild index", Icon: SparkIcon, keywords: "reindex knowledge entities", run: rebuildIndex },
    ],
    [newNote, openDaily, editorCmd, close, nav, exportNotebookLM, rebuildIndex, generateWeekly]
  );

  const commandMode = q.startsWith(">");
  const term = commandMode ? q.slice(1).trim() : q.trim();
  const onEditor = isOnEditor();

  // Build the ranked list of rows for the current query.
  const rows = useMemo(() => {
    if (commandMode) {
      const scored = commands
        .map((c) => ({ c, s: fuzzyScore(term, c.label + " " + (c.keywords || "")) }))
        .filter((x) => x.s !== null)
        .sort((a, b) => (b.s as number) - (a.s as number));
      return scored.map((x) => ({ kind: "command" as const, cmd: x.c }));
    }
    // Plain typing → fuzzy note jump (recent-first when query empty).
    if (!term) {
      return notes.slice(0, 8).map((n) => ({ kind: "note" as const, note: n }));
    }
    const scored = notes
      .map((n) => ({ n, s: fuzzyScore(term, n.title) }))
      .filter((x) => x.s !== null)
      .sort((a, b) => (b.s as number) - (a.s as number))
      .slice(0, 20);
    return scored.map((x) => ({ kind: "note" as const, note: x.n }));
  }, [commandMode, term, commands, notes]);

  useEffect(() => setActive(0), [q]);

  // Keep the active row scrolled into view.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (idx: number) => {
    const row = rows[idx];
    if (!row) return;
    if (row.kind === "note") {
      close();
      nav(`/note/${encodeURIComponent(row.note.id)}`);
    } else {
      row.cmd.run();
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center pt-[12vh] px-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" onClick={close} />
      <div className="relative w-full max-w-xl bg-card rounded-2xl border border-line shadow-soft-lg overflow-hidden animate-fade-up">
        {/* Search field */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-line">
          {commandMode ? (
            <CommandIcon className="text-accent shrink-0" size={20} />
          ) : (
            <SearchIcon className="text-ink-faint shrink-0" size={20} />
          )}
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, rows.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(active);
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
            placeholder={commandMode ? "Run a command…" : "Jump to a note, or type > for commands"}
            className="flex-1 bg-transparent outline-none text-[1.02rem] text-ink placeholder:text-ink-faint"
          />
          <kbd className="hidden sm:inline text-[0.68rem] font-semibold text-ink-faint bg-paper-200 border border-line rounded px-1.5 py-0.5">
            esc
          </kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto py-1.5">
          {rows.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-ink-faint">
              {commandMode ? "No matching command." : "No notes match — try fewer letters, or ⏎ to search."}
            </div>
          ) : (
            rows.map((row, idx) => {
              const isActive = idx === active;
              if (row.kind === "command") {
                const c = row.cmd;
                const dimmed = c.editorOnly && !onEditor;
                return (
                  <button
                    key={c.id}
                    data-idx={idx}
                    onMouseEnter={() => setActive(idx)}
                    onClick={() => choose(idx)}
                    className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                      isActive ? "bg-accent-faint" : "hover:bg-paper-200"
                    }`}
                  >
                    <c.Icon size={17} className={dimmed ? "text-ink-faint" : "text-accent"} />
                    <span className={`flex-1 text-[0.94rem] ${dimmed ? "text-ink-faint" : "text-ink"}`}>
                      {c.label}
                      {dimmed && <span className="text-[0.72rem] ml-2">(open a note first)</span>}
                    </span>
                    {c.hint && (
                      <span className="text-[0.72rem] font-medium text-ink-faint bg-paper-200 rounded px-1.5 py-0.5">
                        {c.hint}
                      </span>
                    )}
                  </button>
                );
              }
              const n = row.note;
              return (
                <button
                  key={n.id}
                  data-idx={idx}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => choose(idx)}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                    isActive ? "bg-accent-faint" : "hover:bg-paper-200"
                  }`}
                >
                  <NotesIcon size={16} className="text-ink-faint shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[0.94rem] text-ink truncate">{n.title}</span>
                    {n.folder && (
                      <span className="block text-[0.72rem] text-ink-faint truncate">{n.folder}</span>
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Footer hint */}
        <div className="flex items-center gap-4 px-4 py-2 border-t border-line text-[0.72rem] text-ink-faint">
          <span><kbd className="font-semibold">↑↓</kbd> to move</span>
          <span><kbd className="font-semibold">⏎</kbd> to open</span>
          <span><kbd className="font-semibold">&gt;</kbd> for commands</span>
        </div>
      </div>
    </div>
  );
}
