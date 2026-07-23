import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api";
import type { Note } from "../../shared/types";
import { renderMarkdown, parseOutline } from "../lib/markdown";
import type { OutlineHeading } from "../lib/markdown";
import { useMarkdown } from "../lib/useMarkdown";
import { CrepeEditor } from "../components/CrepeEditor";
import { LinkPicker } from "../components/LinkPicker";
import { MicButton } from "../components/MicButton";
import { InsertFromLink } from "../components/InsertFromLink";
import { HistoryModal } from "../components/HistoryModal";
import { Button, Spinner, NoteTypeIcon, typeLabel, useToast } from "../components/ui";
import { ProjectChip } from "../components/ProjectChip";
import {
  ArrowLeftIcon,
  LinkIcon,
  EyeIcon,
  PencilIcon,
  TrashIcon,
  CheckIcon,
  SparkIcon,
  GlobeIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GraphNodeIcon,
  DotsIcon,
  HistoryIcon,
  ListIcon,
  SearchIcon,
} from "../components/Icons";
import { LocalGraph } from "../components/LocalGraph";
import { IntelDrawer, type IntelKind } from "../components/IntelDrawer";
import { projectOf } from "../lib/projectColors";
import { onEditorAction } from "../lib/commandBus";
import { DailyNav, dailyDateOf } from "../components/DailyNav";
import { TodayNudge } from "../components/TodayNudge";

/** Local YYYY-MM-DD for "is this today's daily note?" */
function localToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

type Mode = "write" | "markdown" | "read";

// Strip a leading frontmatter block and a redundant leading "# Title".
function stripForEditing(raw: string): { fm: string; body: string } {
  const m = raw.match(/^(---\n[\s\S]*?\n---\n)/);
  const fm = m ? m[1] : "";
  let body = m ? raw.slice(m[0].length) : raw;
  body = body.replace(/^\s*\n/, "");
  return { fm, body };
}

export default function EditorPage() {
  const params = useParams();
  const id = decodeURIComponent((params["*"] as string) || "");
  const nav = useNavigate();
  const toast = useToast();

  const [note, setNote] = useState<Note | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<Mode>("write");
  const [body, setBody] = useState("");
  const [fm, setFm] = useState("");
  const [title, setTitle] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [allTitles, setAllTitles] = useState<Set<string>>(new Set());
  const [showPicker, setShowPicker] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [aiEnabled, setAiEnabled] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [showFormatChip, setShowFormatChip] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  // V7-P3: which per-note intelligence action's drawer is open (if any).
  const [intel, setIntel] = useState<IntelKind | null>(null);
  const [dropActive, setDropActive] = useState(false);
  // Bumped whenever we swap the body wholesale (format / undo / dictation in
  // Write mode) to force the Crepe editor to re-mount with the new content.
  const [contentRev, setContentRev] = useState(0);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const crepeWrapRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number>();
  const chipTimer = useRef<number>();
  const bodyRef = useRef("");
  bodyRef.current = body;
  const fmRef = useRef("");
  fmRef.current = fm;
  const modeRef = useRef<Mode>(mode);
  modeRef.current = mode;

  // Load note.
  useEffect(() => {
    setLoading(true);
    setNote(null);
    api
      .getNote(id)
      .then((n) => {
        setNote(n);
        setTitle(n.title);
        const { fm, body } = stripForEditing(n.raw);
        setFm(fm);
        setBody(body);
        setDirty(false);
      })
      .catch(() => toast.push("Couldn't open that note.", "err"))
      .finally(() => setLoading(false));
    api.listNotes().then((r) => setAllTitles(new Set(r.notes.map((n) => n.title.toLowerCase())))).catch(() => {});
    api.status().then((s) => setAiEnabled(Boolean(s?.aiEnabled))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const doSave = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!note) return;
      setSaving(true);
      try {
        const raw = fmRef.current + (fmRef.current ? "\n" : "") + bodyRef.current;
        const r = await api.saveRaw(note.id, raw);
        setDirty(false);
        // If the file was renamed server-side (rare), keep URL in sync.
        if (r.note.id !== note.id) {
          nav(`/note/${encodeURIComponent(r.note.id)}`, { replace: true });
        }
        if (!opts?.silent) toast.push("Saved", "ok");
      } catch {
        toast.push("Couldn't save — check the app is running.", "err");
      } finally {
        setSaving(false);
      }
    },
    [note, nav, toast]
  );

  // Autosave (debounced) whenever body/fm change.
  const markDirty = (nextBody?: string) => {
    if (nextBody !== undefined) setBody(nextBody);
    setDirty(true);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => doSave({ silent: true }), 900);
  };

  // Save on unmount / navigation if dirty.
  useEffect(() => {
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (chipTimer.current) window.clearTimeout(chipTimer.current);
    };
  }, []);

  // Replace the whole body at once (format / undo / dictation in Write mode).
  // Bumps contentRev so the Crepe editor re-mounts with the new markdown.
  const replaceBody = useCallback((next: string) => {
    setBody(next);
    setContentRev((r) => r + 1);
    setDirty(true);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => doSave({ silent: true }), 900);
  }, [doSave]);

  // ---- Smart formatting ----

  const runFormat = useCallback(async () => {
    if (!aiEnabled || formatting) return;
    const original = bodyRef.current;
    if (!original.trim()) {
      toast.push("There's nothing to format yet.", "info");
      return;
    }
    setShowFormatChip(false);
    setFormatting(true);
    try {
      const r = await api.format(original, "paste");
      if (r.ok && typeof r.formatted === "string" && r.formatted.trim()) {
        replaceBody(r.formatted.trim());
        // Quiet "via <provider>" note when a fallback provider did the work.
        const via = r.viaLabel && r.viaLabel !== "Gemini" ? ` · via ${r.viaLabel}` : "";
        toast.push(`Formatted${via}`, "ok", {
          action: { label: "Undo", onClick: () => replaceBody(original) },
        });
      } else {
        toast.push(r.message || "Couldn't format that text.", r.aiEnabled === false ? "info" : "err");
      }
    } catch {
      toast.push("Couldn't reach the formatter — is the app running?", "err");
    } finally {
      setFormatting(false);
    }
  }, [aiEnabled, formatting, replaceBody, toast]);

  // Show the "Format this?" chip after a large plain-text paste.
  const onLargePaste = useCallback(() => {
    if (!aiEnabled) return; // keyless → no chip (button carries the friendly tooltip)
    setShowFormatChip(true);
    window.clearTimeout(chipTimer.current);
    chipTimer.current = window.setTimeout(() => setShowFormatChip(false), 8000);
  }, [aiEnabled]);

  // Wire the global command palette to editor actions. Navigation & save/format
  // are handled directly; dictate / insert-link / move-project just click their
  // existing toolbar buttons so there's one source of truth for each.
  useEffect(() => {
    return onEditorAction((action) => {
      switch (action) {
        case "toggle-mode":
          setMode((m) => (m === "read" ? "write" : "read"));
          return true;
        case "save":
          void doSave();
          return true;
        case "format":
          void runFormat();
          return true;
        case "dictate": {
          const btn = toolbarRef.current
            ?.querySelector('[data-cmd="dictate"]')
            ?.querySelector<HTMLButtonElement>("button");
          btn?.click();
          return Boolean(btn);
        }
        case "insert-link": {
          const btn = toolbarRef.current
            ?.querySelector('[data-cmd="insert-link"]')
            ?.querySelector<HTMLButtonElement>("button");
          btn?.click();
          return Boolean(btn);
        }
        case "insert-wikilink":
          setPickerQuery("");
          setShowPicker(true);
          return true;
        case "move-project": {
          // ProjectChip lives below the toolbar, so query the page for it.
          const btn = document
            .querySelector('[data-cmd="move-project"]')
            ?.querySelector<HTMLButtonElement>("button");
          btn?.click();
          return Boolean(btn);
        }
        // V7-P3 per-note intelligence actions → open the slide-over drawer.
        case "make-flashcards":
          setIntel("flashcards");
          return true;
        case "find-gaps":
          setIntel("gaps");
          return true;
        case "find-contradictions":
          setIntel("contradictions");
          return true;
        case "learning-path":
          setIntel("learning-path");
          return true;
        case "compare-with":
          setIntel("compare");
          return true;
        case "quiz-me":
          nav(`/study?noteId=${encodeURIComponent(id)}&mode=quiz`);
          return true;
        default:
          return false;
      }
    });
  }, [doSave, runFormat, nav, id]);

  // Insert text into the note. In markdown mode, at the caret; otherwise
  // appended to the end of the body. Shared by dictation and "Insert from link".
  const insertAt = useCallback((text: string, doneMsg: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (modeRef.current === "markdown" && taRef.current) {
      const ta = taRef.current;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const cur = bodyRef.current;
      const next = cur.slice(0, start) + clean + cur.slice(end);
      const caret = start + clean.length;
      markDirty(next);
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(caret, caret);
      });
    } else {
      const cur = bodyRef.current;
      const joiner = cur.trim() ? (cur.endsWith("\n") ? "\n" : "\n\n") : "";
      replaceBody(cur + joiner + clean);
    }
    toast.push(doneMsg, "ok");
  }, [markDirty, replaceBody, toast]);

  const insertText = useCallback(
    (text: string) => insertAt(text, "Added your dictation"),
    [insertAt]
  );
  const insertFromLink = useCallback(
    (markdown: string) => insertAt(markdown, "Added the link's content"),
    [insertAt]
  );

  // ---- Image / file attachments (paste + drag-drop) ----

  const readAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });

  const uploadFiles = useCallback(
    async (files: File[]) => {
      const usable = files.filter((f) => f.size > 0);
      if (!usable.length) return;
      for (const file of usable) {
        try {
          const dataBase64 = await readAsDataUrl(file);
          const r = await api.uploadAttachment({ dataBase64, mime: file.type, name: file.name });
          if (r.ok) {
            insertAt(r.markdown, r.isImage ? "Image added" : "File attached");
          }
        } catch (e) {
          toast.push(e instanceof Error ? e.message : "Couldn't attach that file.", "err");
        }
      }
    },
    [insertAt, toast]
  );

  // Pull image/file items out of a clipboard or drag DataTransfer.
  const filesFromTransfer = (dt: DataTransfer | null): File[] => {
    if (!dt) return [];
    const out: File[] = [];
    if (dt.items && dt.items.length) {
      for (const it of Array.from(dt.items)) {
        if (it.kind === "file") {
          const f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    } else if (dt.files) {
      out.push(...Array.from(dt.files));
    }
    return out;
  };

  // Hook paste events on the Crepe wrapper (capture phase) and the markdown
  // textarea. Pasted image/file → upload + insert markdown. >400 chars of
  // pasted plain text → the "Format this?" chip.
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      const files = filesFromTransfer(e.clipboardData);
      if (files.length) {
        // Intercept so Crepe/textarea don't also try to embed the raw image.
        e.preventDefault();
        e.stopPropagation();
        void uploadFiles(files);
        return;
      }
      const text = e.clipboardData?.getData("text/plain") || "";
      if (text.length > 400) onLargePaste();
    };
    const wrap = crepeWrapRef.current;
    wrap?.addEventListener("paste", handler, true);
    const ta = taRef.current;
    ta?.addEventListener("paste", handler);
    return () => {
      wrap?.removeEventListener("paste", handler, true);
      ta?.removeEventListener("paste", handler);
    };
  }, [onLargePaste, uploadFiles, mode]);

  const commitRename = async () => {
    if (!note || !title.trim() || title.trim() === note.title) return;
    try {
      const r = await api.renameNote(note.id, title.trim());
      toast.push("Renamed", "ok");
      nav(`/note/${encodeURIComponent(r.note.id)}`, { replace: true });
    } catch {
      toast.push("Couldn't rename.", "err");
    }
  };

  const moveToProject = async (folder: string) => {
    if (!note) return;
    try {
      const r = await api.moveNote(note.id, folder);
      if (r.note.id !== note.id) {
        toast.push(folder && folder !== "Inbox" ? `Moved to “${folder}”` : "Moved to Inbox", "ok");
        nav(`/note/${encodeURIComponent(r.note.id)}`, { replace: true });
      }
    } catch {
      toast.push("Couldn't move that note.", "err");
    }
  };

  const handleDelete = async () => {
    if (!note) return;
    if (!confirm(`Delete “${note.title}”? This removes the file from your vault.`)) return;
    try {
      await api.deleteNote(note.id);
      toast.push("Note deleted", "ok");
      nav("/notes");
    } catch {
      toast.push("Couldn't delete.", "err");
    }
  };

  // Insert a [[wikilink]] at the textarea caret (markdown mode) or append.
  const insertLink = (noteTitle: string) => {
    const link = `[[${noteTitle}]]`;
    if (mode === "markdown" && taRef.current) {
      const ta = taRef.current;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      // If we were completing a "[[" trigger, replace back to the trigger.
      const before = body.slice(0, start);
      const triggerIdx = before.lastIndexOf("[[");
      let newBody: string;
      let caret: number;
      if (triggerIdx !== -1 && triggerIdx >= start - 40 && !before.slice(triggerIdx).includes("]]")) {
        newBody = body.slice(0, triggerIdx) + link + body.slice(end);
        caret = triggerIdx + link.length;
      } else {
        newBody = body.slice(0, start) + link + body.slice(end);
        caret = start + link.length;
      }
      markDirty(newBody);
      requestAnimationFrame(() => {
        ta.focus();
        ta.setSelectionRange(caret, caret);
      });
    } else {
      // write/read mode → append to end of body
      markDirty(body + (body.endsWith("\n") ? "" : "\n") + link);
      toast.push(`Linked to “${noteTitle}”`, "ok");
    }
    setShowPicker(false);
    setPickerQuery("");
  };

  // Detect "[[" typed in the raw textarea → open inline picker.
  const onTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    markDirty(val);
    const caret = e.target.selectionStart;
    const before = val.slice(0, caret);
    const m = before.match(/\[\[([^\]\n]*)$/);
    if (m) {
      setPickerQuery(m[1]);
      setShowPicker(true);
    } else if (showPicker) {
      setShowPicker(false);
    }
  };

  const linkNote = async (relatedId: string, relatedTitle: string) => {
    // Turn a suggestion into a real [[wikilink]] appended to the note.
    const newBody = body + (body.trim().endsWith("\n") || !body.trim() ? "" : "\n") +
      (/##\s*Related notes/i.test(body) ? "" : "\n") + `\n- [[${relatedTitle}]]`;
    markDirty(newBody);
    await doSave({ silent: true });
    toast.push(`Linked to “${relatedTitle}”`, "ok");
    // refresh backlinks/related
    api.getNote(id).then((n) => setNote(n)).catch(() => {});
  };

  const rendered = useMemo(
    () => renderMarkdown(body, allTitles),
    [body, allTitles]
  );

  // Read-mode markdown hydration (embeds, heading anchors, highlight) + clicks.
  const readRef = useRef<HTMLDivElement>(null);
  const { onClick: onPreviewClick, scrollToHeading } = useMarkdown({
    ref: readRef,
    knownTitles: allTitles,
    rendered,
    onOpenNote: (openId) => nav(`/note/${encodeURIComponent(openId)}`),
    // Re-hydrate when Read mode becomes visible (the container only mounts then).
    extraDeps: [mode],
  });

  // Outline (headings tree) — parsed from the live body, works in all 3 modes.
  const outline = useMemo(() => parseOutline(body), [body]);

  // Scroll to a heading by slug in whichever mode is active.
  const jumpToHeading = useCallback(
    (slug: string, text: string) => {
      if (modeRef.current === "read") {
        scrollToHeading(readRef.current, slug);
        return;
      }
      if (modeRef.current === "markdown" && taRef.current) {
        // Move the textarea caret to the heading line.
        const cur = bodyRef.current;
        const lines = cur.split("\n");
        let pos = 0;
        for (const ln of lines) {
          if (/^#{1,6}\s/.test(ln) && ln.replace(/^#{1,6}\s+/, "").trim() === text) break;
          pos += ln.length + 1;
        }
        const ta = taRef.current;
        ta.focus();
        ta.setSelectionRange(pos, pos);
        // Nudge the caret line into view.
        const before = cur.slice(0, pos);
        const ratio = before.length / Math.max(cur.length, 1);
        ta.scrollTop = ratio * (ta.scrollHeight - ta.clientHeight);
        return;
      }
      // Write (Crepe) mode: scroll to the matching heading node in the DOM.
      const host = crepeWrapRef.current;
      if (host) {
        const heads = Array.from(host.querySelectorAll("h1,h2,h3,h4,h5,h6"));
        const match = heads.find((h) => (h.textContent || "").trim() === text);
        if (match) (match as HTMLElement).scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [scrollToHeading]
  );

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-8 py-16 flex items-center gap-3 text-ink-soft">
        <Spinner /> Opening note…
      </div>
    );
  }
  if (!note) {
    return (
      <div className="max-w-3xl mx-auto px-8 py-16 text-center">
        <p className="text-ink-soft">That note couldn't be found.</p>
        <Button onClick={() => nav("/notes")} variant="soft" className="mt-4">
          Back to notes
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      {/* Editor column */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-5 sm:px-8 py-6">
          {/* Top bar */}
          <div className="flex flex-wrap items-center justify-between mb-6 gap-3">
            <button
              onClick={() => nav(-1)}
              className="flex items-center gap-1.5 text-sm font-medium text-ink-soft hover:text-ink transition-colors"
            >
              <ArrowLeftIcon size={17} /> Back
            </button>
            <div ref={toolbarRef} className="flex flex-wrap items-center justify-end gap-2">
              <div className="inline-flex bg-paper-200 rounded-xl p-1 border border-line mr-1">
                <ModeBtn active={mode === "write"} onClick={() => setMode("write")} Icon={PencilIcon} label="Write" />
                <ModeBtn active={mode === "read"} onClick={() => setMode("read")} Icon={EyeIcon} label="Read" />
                <ModeBtn active={mode === "markdown"} onClick={() => setMode("markdown")} label="Markdown" />
              </div>
              <Button variant="soft" onClick={() => { setPickerQuery(""); setShowPicker(true); }}>
                <LinkIcon size={15} /> Insert link
              </Button>
              <span data-cmd="insert-link">
                <InsertFromLink aiEnabled={aiEnabled} onInsert={insertFromLink} />
              </span>
              {aiEnabled ? (
                <>
                  <Button
                    variant="soft"
                    onClick={runFormat}
                    disabled={formatting}
                    title="Tidy this note's structure with AI (your words stay the same)"
                  >
                    {formatting ? <Spinner size={15} /> : <SparkIcon size={15} />}
                    {formatting ? "Formatting…" : "Format"}
                  </Button>
                  <span data-cmd="dictate">
                    <MicButton context={body} onInsert={insertText} />
                  </span>
                </>
              ) : (
                <Button
                  variant="soft"
                  onClick={() => toast.push("Add a free AI key in Settings to format notes and dictate.", "info")}
                  title="Add a free AI key in Settings to switch this on"
                  className="opacity-60"
                >
                  <SparkIcon size={15} /> Format
                </Button>
              )}
              <div className="relative">
                <button
                  onClick={() => setShowMenu((v) => !v)}
                  title="More"
                  aria-label="More actions"
                  className={`p-2.5 rounded-xl transition-colors ${
                    showMenu ? "bg-paper-200 text-ink" : "text-ink-faint hover:text-ink hover:bg-paper-200"
                  }`}
                >
                  <DotsIcon size={17} />
                </button>
                {showMenu && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setShowMenu(false)} />
                    <div className="absolute right-0 top-full mt-1.5 z-40 w-56 bg-card rounded-xl border border-line shadow-soft-lg py-1.5 animate-fade-up">
                      <p className="px-3.5 pt-1 pb-1.5 text-[0.68rem] font-semibold text-ink-faint uppercase tracking-wide">
                        Study &amp; analyze
                      </p>
                      <MenuItem
                        onClick={() => { setShowMenu(false); setIntel("flashcards"); }}
                        Icon={SparkIcon}
                        label="Make flashcards"
                      />
                      <MenuItem
                        onClick={() => { setShowMenu(false); nav(`/study?noteId=${encodeURIComponent(id)}&mode=quiz`); }}
                        Icon={ListIcon}
                        label="Quiz me"
                      />
                      <MenuItem
                        onClick={() => { setShowMenu(false); setIntel("gaps"); }}
                        Icon={SearchIcon}
                        label="Find gaps"
                      />
                      <MenuItem
                        onClick={() => { setShowMenu(false); setIntel("contradictions"); }}
                        Icon={SparkIcon}
                        label="Find contradictions"
                      />
                      <MenuItem
                        onClick={() => { setShowMenu(false); setIntel("compare"); }}
                        Icon={LinkIcon}
                        label="Compare with…"
                      />
                      <MenuItem
                        onClick={() => { setShowMenu(false); setIntel("learning-path"); }}
                        Icon={ListIcon}
                        label="Build a learning path"
                      />
                      <div className="my-1 border-t border-line" />
                      <button
                        onClick={() => {
                          setShowMenu(false);
                          setShowHistory(true);
                        }}
                        className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-ink hover:bg-paper-200 transition-colors"
                      >
                        <HistoryIcon size={16} className="text-ink-soft" /> Version history
                      </button>
                      <button
                        onClick={() => {
                          setShowMenu(false);
                          handleDelete();
                        }}
                        className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-[#a5352f] hover:bg-[#f6e3e0] transition-colors"
                      >
                        <TrashIcon size={16} /> Delete note
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Daily-note navigation (prev/next day + calendar). */}
          {dailyDateOf(note.id) && <DailyNav date={dailyDateOf(note.id)!} />}

          {/* Today's daily note: a subtle On-This-Day + revisit nudge (UI only). */}
          {dailyDateOf(note.id) === localToday() && <TodayNudge />}

          {/* Project chip + source banner */}
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span data-cmd="move-project">
              <ProjectChip current={projectOf(note.folder)} onMove={moveToProject} />
            </span>
            {note.source && (
              <a
                href={note.source}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 text-[0.82rem] text-accent bg-accent-faint px-3 py-1.5 rounded-lg hover:bg-accent-soft transition-colors"
              >
                {note.type === "youtube" ? <NoteTypeIcon type="youtube" /> : <GlobeIcon size={14} />}
                {typeLabel(note.type)} · view original
              </a>
            )}
          </div>

          {/* Title */}
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            className="w-full font-serif text-[1.7rem] sm:text-[2.1rem] font-semibold text-ink tracking-tight bg-transparent outline-none mb-1 placeholder:text-ink-faint"
            placeholder="Untitled"
          />
          <div className="flex items-center gap-3 text-[0.78rem] text-ink-faint mb-6">
            <span>{note.wordCount} words</span>
            <span className="flex items-center gap-1">
              {saving ? (
                <><Spinner size={12} /> Saving…</>
              ) : dirty ? (
                "Unsaved changes"
              ) : (
                <><CheckIcon size={13} /> Saved</>
              )}
            </span>
          </div>

          {/* Editor surface */}
          <div
            className="relative pb-24"
            ref={crepeWrapRef}
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer.types || []).includes("Files")) {
                e.preventDefault();
                setDropActive(true);
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDropActive(false);
            }}
            onDrop={(e) => {
              const files = filesFromTransfer(e.dataTransfer);
              if (files.length) {
                e.preventDefault();
                setDropActive(false);
                void uploadFiles(files);
              }
            }}
          >
            {dropActive && (
              <div className="absolute inset-0 z-40 rounded-2xl border-2 border-dashed border-accent bg-accent-faint/60 flex items-center justify-center pointer-events-none">
                <span className="text-sm font-semibold text-accent">Drop to attach</span>
              </div>
            )}
            {/* Floating "Format this?" chip after a large paste */}
            {showFormatChip && aiEnabled && (
              <div className="absolute -top-1 right-0 z-30 animate-fade-up">
                <button
                  onClick={runFormat}
                  disabled={formatting}
                  className="flex items-center gap-1.5 rounded-full bg-ink text-paper text-[0.82rem] font-semibold pl-3 pr-3.5 py-2 shadow-soft-lg hover:bg-accent transition-colors"
                >
                  {formatting ? <Spinner size={14} /> : <SparkIcon size={14} />}
                  {formatting ? "Formatting…" : "Format this?"}
                </button>
              </div>
            )}

            {mode === "write" && (
              <div className="crepe-wrap">
                <CrepeEditor initialMarkdown={body} docKey={`${note.id}#${contentRev}`} onChange={(md) => markDirty(md)} />
              </div>
            )}

            {mode === "markdown" && (
              <div className="relative">
                <textarea
                  ref={taRef}
                  value={body}
                  onChange={onTextareaChange}
                  onBlur={() => setTimeout(() => setShowPicker(false), 150)}
                  spellCheck
                  className="w-full min-h-[60vh] bg-card rounded-2xl border border-line shadow-card p-5 font-mono text-[0.92rem] leading-relaxed text-ink outline-none focus:border-accent-soft resize-none"
                  placeholder="Write in Markdown. Type [[ to link a note."
                />
                {showPicker && (
                  <div className="absolute left-5 top-16">
                    <LinkPicker
                      query={pickerQuery}
                      onPick={insertLink}
                      onClose={() => setShowPicker(false)}
                    />
                  </div>
                )}
              </div>
            )}

            {mode === "read" && (
              <div
                ref={readRef}
                className="prose-note"
                onClick={onPreviewClick}
                dangerouslySetInnerHTML={{ __html: rendered }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Right rail: outline + backlinks + related */}
      <aside className="w-[300px] shrink-0 border-l border-line bg-paper-100/40 overflow-y-auto hidden xl:block">
        <div className="p-5 space-y-6">
          <OutlineSection headings={outline} onJump={jumpToHeading} />

          <Panel title="Mentioned in" count={note.backlinks.length}>
            {note.backlinks.length === 0 ? (
              <EmptyRail text="No other notes link here yet. Add a [[link]] from another note and it'll show up." />
            ) : (
              note.backlinks.map((b) => (
                <RailLink key={b.id} onClick={() => nav(`/note/${encodeURIComponent(b.id)}`)} title={b.title} context={b.context} />
              ))
            )}
            <UnlinkedMentions
              noteId={note.id}
              onOpen={(mid) => nav(`/note/${encodeURIComponent(mid)}`)}
            />
          </Panel>

          <NeighborhoodSection noteId={note.id} />

          <Panel title="Related notes" count={note.related?.length || 0} ai>
            {!note.related ? null : note.related.length === 0 ? (
              <EmptyRail
                text={
                  allTitles.size < 2
                    ? "Add more notes and the AI will suggest connections here."
                    : "No strong matches yet. As you write more, related notes appear here."
                }
              />
            ) : (
              note.related.map((r) => (
                <div key={r.id} className="group">
                  <button
                    onClick={() => nav(`/note/${encodeURIComponent(r.id)}`)}
                    className="w-full text-left flex items-start gap-2 px-3 py-2 rounded-lg hover:bg-paper-200 transition-colors"
                  >
                    <NoteTypeIcon type={r.type} className="text-ink-faint mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium text-ink truncate">{r.title}</span>
                      <span className="text-[0.72rem] text-accent">{Math.round(r.score * 100)}% related</span>
                    </span>
                  </button>
                  {!note.outlinks.includes(r.id) && (
                    <button
                      onClick={() => linkNote(r.id, r.title)}
                      className="ml-9 -mt-1 mb-1 text-[0.72rem] font-semibold text-accent opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1"
                    >
                      <LinkIcon size={11} /> Link it
                    </button>
                  )}
                </div>
              ))
            )}
            {note.related === undefined && (
              <EmptyRail text="Turn on AI in Settings to see notes connected by meaning." />
            )}
          </Panel>
        </div>
      </aside>

      {/* Insert-link modal (works in any mode) */}
      {showPicker && mode !== "markdown" && (
        <LinkPicker
          query={pickerQuery}
          onQueryChange={setPickerQuery}
          onPick={insertLink}
          onClose={() => setShowPicker(false)}
          anchor="modal"
        />
      )}

      {/* V7-P3: per-note intelligence slide-over */}
      {intel && note && (
        <IntelDrawer
          kind={intel}
          noteId={note.id}
          noteTitle={note.title}
          onClose={() => setIntel(null)}
        />
      )}

      {/* Version history */}
      {showHistory && note && (
        <HistoryModal
          noteId={note.id}
          knownTitles={allTitles}
          onClose={() => setShowHistory(false)}
          onRestored={() => {
            setShowHistory(false);
            api
              .getNote(note.id)
              .then((n) => {
                setNote(n);
                const stripped = stripForEditing(n.raw);
                setFm(stripped.fm);
                setBody(stripped.body);
                setContentRev((r) => r + 1);
                setDirty(false);
              })
              .catch(() => {});
            toast.push("Restored that version", "ok");
          }}
        />
      )}
    </div>
  );
}

// Outline (headings tree) — click scrolls to the heading in the active mode.
function OutlineSection({
  headings,
  onJump,
}: {
  headings: OutlineHeading[];
  onJump: (slug: string, text: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const minLevel = headings.length ? Math.min(...headings.map((h) => h.level)) : 1;
  return (
    <div>
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 mb-2 px-1 group">
        {open ? (
          <ChevronDownIcon className="text-ink-faint" size={14} />
        ) : (
          <ChevronRightIcon className="text-ink-faint" size={14} />
        )}
        <ListIcon className="text-ink-soft" size={14} />
        <h3 className="text-[0.82rem] font-semibold text-ink uppercase tracking-wide">Outline</h3>
      </button>
      {open &&
        (headings.length === 0 ? (
          <EmptyRail text="Add ## headings and they'll appear here for quick jumps." />
        ) : (
          <div className="space-y-0.5">
            {headings.map((h, idx) => (
              <button
                key={`${h.slug}-${idx}`}
                onClick={() => onJump(h.slug, h.text)}
                className="w-full text-left text-[0.82rem] text-ink-soft hover:text-accent hover:bg-paper-200 rounded-md py-1 pr-2 truncate transition-colors block"
                style={{ paddingLeft: `${0.5 + (h.level - minLevel) * 0.85}rem` }}
                title={h.text}
              >
                {h.text}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}

// Unlinked mentions — other notes naming this title without a [[link]].
function UnlinkedMentions({ noteId, onOpen }: { noteId: string; onOpen: (id: string) => void }) {
  const toast = useToast();
  const [mentions, setMentions] = useState<{ id: string; title: string; context: string }[] | null>(null);
  const [linking, setLinking] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .unlinkedMentions(noteId)
      .then((r) => setMentions(r.mentions))
      .catch(() => setMentions([]));
  }, [noteId]);

  useEffect(() => {
    setMentions(null);
    load();
  }, [load]);

  if (!mentions || mentions.length === 0) return null;

  const linkIt = async (sourceId: string) => {
    setLinking(sourceId);
    try {
      await api.linkMention(noteId, sourceId);
      toast.push("Linked", "ok");
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't link that mention.", "err");
    } finally {
      setLinking(null);
    }
  };

  return (
    <div className="mt-4 pt-3 border-t border-line/70">
      <div className="flex items-center gap-2 mb-2 px-1">
        <h4 className="text-[0.72rem] font-semibold text-ink-soft uppercase tracking-wide">
          Unlinked mentions
        </h4>
        <span className="text-[0.68rem] font-semibold text-ink-faint bg-paper-300 rounded-full px-1.5 py-0.5">
          {mentions.length}
        </span>
      </div>
      <div className="space-y-1.5">
        {mentions.map((m) => (
          <div key={m.id} className="px-3 py-2 rounded-lg hover:bg-paper-200 transition-colors group">
            <button onClick={() => onOpen(m.id)} className="block w-full text-left">
              <span className="block text-sm font-medium text-ink truncate">{m.title}</span>
              <span className="block text-[0.75rem] text-ink-faint line-clamp-2 mt-0.5">{m.context}</span>
            </button>
            <button
              onClick={() => linkIt(m.id)}
              disabled={linking === m.id}
              className="mt-1 text-[0.72rem] font-semibold text-accent opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1"
            >
              {linking === m.id ? <Spinner size={11} /> : <LinkIcon size={11} />} Link it
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// A row in the ⋯ overflow menu.
function MenuItem({
  onClick,
  Icon,
  label,
}: {
  onClick: () => void;
  Icon: (p: any) => JSX.Element;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm text-ink hover:bg-paper-200 transition-colors"
    >
      <Icon size={16} className="text-ink-soft" /> {label}
    </button>
  );
}

function ModeBtn({
  active,
  onClick,
  Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  Icon?: (p: any) => JSX.Element;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[0.82rem] font-medium transition-all ${
        active ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"
      }`}
    >
      {Icon && <Icon size={14} />} {label}
    </button>
  );
}

function Panel({
  title,
  count,
  ai,
  children,
}: {
  title: string;
  count: number;
  ai?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2 px-1">
        {ai && <SparkIcon className="text-accent" size={14} />}
        <h3 className="text-[0.82rem] font-semibold text-ink uppercase tracking-wide">{title}</h3>
        {count > 0 && (
          <span className="text-[0.7rem] font-semibold text-ink-faint bg-paper-300 rounded-full px-1.5 py-0.5 min-w-[18px] text-center">
            {count}
          </span>
        )}
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function RailLink({ title, context, onClick }: { title: string; context?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-2 rounded-lg hover:bg-paper-200 transition-colors block">
      <span className="block text-sm font-medium text-ink truncate">{title}</span>
      {context && <span className="block text-[0.75rem] text-ink-faint line-clamp-2 mt-0.5">{context}</span>}
    </button>
  );
}

function EmptyRail({ text }: { text: string }) {
  return <p className="text-[0.8rem] text-ink-faint leading-snug px-3 py-1">{text}</p>;
}

// Collapsible "Neighborhood" local-graph section, above Related notes.
function NeighborhoodSection({ noteId }: { noteId: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 mb-2 px-1 group"
      >
        {open ? (
          <ChevronDownIcon className="text-ink-faint" size={14} />
        ) : (
          <ChevronRightIcon className="text-ink-faint" size={14} />
        )}
        <GraphNodeIcon className="text-ink-soft" size={14} />
        <h3 className="text-[0.82rem] font-semibold text-ink uppercase tracking-wide">Neighborhood</h3>
      </button>
      {open && <LocalGraph rootId={noteId} />}
    </div>
  );
}
