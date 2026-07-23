// QuickCapture — paste ANYTHING and it becomes knowledge.
//
// A gesture-based paste box (not system-wide clipboard polling — that's
// impossible for a local web app, and we're honest about it). It detects what
// you paste and routes it:
//   • a link  → /api/capture (with a capture-type quick-picker) → structured note
//   • text    → a new formatted note (reuses the format pass)
//   • an image → saved to attachments + a note stub (vision OCR is deferred to V6.1)
//
// ⌘-accessible via the command palette, and available as a Home affordance.

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { Button, Spinner, useToast } from "./ui";
import { LinkIcon, SparkIcon, XIcon, ImageIcon, PlusIcon, SearchIcon, FolderIcon, CheckIcon } from "./Icons";
import { SuggestedLinks, type SuggestedLink } from "./SuggestedLinks";

// The capture-type quick-picker (shown whenever a link is detected).
const CAPTURE_TYPES: { value: string; label: string }[] = [
  { value: "article", label: "Entire article" },
  { value: "summary", label: "Summary only" },
  { value: "key-ideas", label: "Key ideas" },
  { value: "quotes", label: "Important quotes" },
  { value: "technical", label: "Technical concepts" },
  { value: "faq", label: "FAQ" },
  { value: "pricing", label: "Pricing" },
];

type Detected = "empty" | "link" | "text" | "image";
type Destination = "new" | "existing";
/** The chosen note to append to (id + title), or null for a new note. */
type PickedNote = { id: string; title: string } | null;

const URL_RE = /^https?:\/\/\S+$/i;
const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;

/** Classify pasted content. Link = a single URL line; image = an image data URL. */
function detect(text: string, image: string | null): Detected {
  if (image) return "image";
  const t = text.trim();
  if (!t) return "empty";
  if (DATA_IMAGE_RE.test(t)) return "image";
  // A single line that is just a URL → treat as a link to capture.
  if (URL_RE.test(t) && !/\s/.test(t)) return "link";
  return "text";
}

export function QuickCapture({
  aiEnabled,
  onClose,
  onSaved,
}: {
  aiEnabled: boolean;
  onClose: () => void;
  /** Called after a note is created, so the opener can refresh recents. */
  onSaved?: () => void;
}) {
  const nav = useNavigate();
  const toast = useToast();
  const [text, setText] = useState("");
  const [image, setImage] = useState<{ dataUrl: string; mime: string; name?: string } | null>(null);
  const [captureType, setCaptureType] = useState("article");
  const [busy, setBusy] = useState(false);
  const [linkModal, setLinkModal] = useState<{ noteId: string; title: string; links: SuggestedLink[] } | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  // ---- Destination + project controls ----
  // Where the capture is saved: a fresh note, or appended to an existing one.
  const [destination, setDestination] = useState<Destination>("new");
  const [pickedNote, setPickedNote] = useState<PickedNote>(null);
  // The project (folder) a new note is filed into. "" = Inbox, else folder name.
  const [projects, setProjects] = useState<{ name: string; isInbox: boolean }[]>([]);
  const [project, setProject] = useState<string>("Clippings");
  // Note-picker search state (for "add to an existing note").
  const [noteQuery, setNoteQuery] = useState("");
  const [noteHits, setNoteHits] = useState<{ id: string; title: string }[]>([]);

  const kind = detect(text, image?.dataUrl || null);

  useEffect(() => {
    requestAnimationFrame(() => areaRef.current?.focus());
  }, []);

  // Load the project list once (Inbox + Clippings + each project folder).
  useEffect(() => {
    api
      .projects()
      .then((r) => setProjects(r.projects.map((p) => ({ name: p.name, isInbox: p.isInbox }))))
      .catch(() => {});
  }, []);

  // Sensible default destination folder per kind: links land in the shared
  // Clippings space; loose text/images default to the Inbox. (Only nudges the
  // default while it's still untouched at one of these two values.)
  useEffect(() => {
    setProject((cur) => {
      if (cur !== "Clippings" && cur !== "Inbox") return cur; // user chose a project — leave it
      if (kind === "text" || kind === "image") return "Inbox";
      return "Clippings";
    });
  }, [kind]);

  // Live note search for the "add to an existing note" picker.
  useEffect(() => {
    if (destination !== "existing") return;
    let alive = true;
    api
      .linkSuggest(noteQuery)
      .then((r) => {
        if (alive) setNoteHits(r.suggestions.map((s) => ({ id: s.id, title: s.title })));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [destination, noteQuery]);

  // Escape closes (unless the link modal is up — it owns Escape then).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !linkModal) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, linkModal]);

  // Handle a pasted image (from the OS clipboard, gesture-based) → dataURL.
  const onPaste = useCallback((e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const it of items) {
      if (it.type.startsWith("image/")) {
        const file = it.getAsFile();
        if (!file) continue;
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = () =>
          setImage({ dataUrl: String(reader.result), mime: file.type, name: file.name || "pasted-image" });
        reader.readAsDataURL(file);
        return;
      }
    }
  }, []);

  const reset = () => {
    setText("");
    setImage(null);
  };

  const submit = async () => {
    if (busy) return;
    if (kind === "empty") {
      toast.push("Paste a link, some text, or an image first.", "info");
      return;
    }
    // Guard: appending but no note chosen yet.
    const appendId = destination === "existing" ? pickedNote?.id : undefined;
    if (destination === "existing" && !appendId) {
      toast.push("Pick a note to add this to first.", "info");
      return;
    }
    setBusy(true);
    try {
      if (kind === "link") {
        const r = await api.capture(text.trim(), {
          kind: "url",
          captureType,
          project: destination === "new" ? project : undefined,
          appendToNoteId: appendId,
        });
        if (r.ok && r.note) {
          const where = appendId ? `Added to “${r.note.title}”` : `Saved “${r.note.title}”`;
          toast.push(where, "ok");
          r.warnings?.forEach((w) => toast.push(w, "info"));
          onSaved?.();
          // Only offer link suggestions for a fresh note (appending skips them).
          const links = appendId ? [] : r.suggestedLinks || [];
          if (links.length) {
            setLinkModal({ noteId: r.note.id, title: r.note.title, links });
          } else {
            onClose();
            nav(`/note/${encodeURIComponent(r.note.id)}`);
          }
        } else {
          toast.push(r.message || "Couldn't save that link.", "err");
        }
      } else if (kind === "text") {
        const body = text.trim();
        // Tidy the text into markdown when AI is on; otherwise save it verbatim.
        let formatted = body;
        if (aiEnabled) {
          try {
            const f = await api.format(body, "paste");
            if (f.ok && f.formatted?.trim()) formatted = f.formatted.trim();
          } catch {
            /* keyless / quota — fall back to the raw text, still saved */
          }
        }
        if (appendId) {
          const r = await api.appendToNote(appendId, formatted);
          toast.push(`Added to “${r.note.title}”`, "ok");
          onSaved?.();
          onClose();
          nav(`/note/${encodeURIComponent(r.note.id)}`);
        } else {
          const title = deriveTitle(body);
          const r = await api.createNote({ title, body: formatted, folder: folderForProject(project) });
          toast.push(`Saved “${r.note.title}”`, "ok");
          onSaved?.();
          onClose();
          nav(`/note/${encodeURIComponent(r.note.id)}`);
        }
      } else if (kind === "image") {
        const src = image?.dataUrl || text.trim();
        const mime = image?.mime || (src.match(/^data:([^;]+);/)?.[1] ?? "image/png");
        const up = await api.uploadAttachment({ dataBase64: src, mime, name: image?.name });
        if (!up.ok) {
          toast.push("Couldn't save that image.", "err");
        } else if (appendId) {
          // Append just the image markdown onto the chosen note.
          const r = await api.appendToNote(appendId, up.markdown);
          toast.push(`Added the image to “${r.note.title}”`, "ok");
          onSaved?.();
          onClose();
          nav(`/note/${encodeURIComponent(r.note.id)}`);
        } else {
          // Honest stub — vision OCR is deferred to V6.1.
          const body = [
            up.markdown,
            "",
            "> Saved the image. Understanding what's *in* it (text, diagrams) needs a vision-capable AI key — that's coming in a later update. For now, add your own notes below.",
            "",
          ].join("\n");
          const r = await api.createNote({ title: "Captured image", body, folder: folderForProject(project) });
          toast.push("Image saved to your notes", "ok");
          onSaved?.();
          onClose();
          nav(`/note/${encodeURIComponent(r.note.id)}`);
        }
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Something went wrong.", "err");
    } finally {
      setBusy(false);
    }
  };

  const hint =
    kind === "link"
      ? "Looks like a link — we'll clip it into a structured note."
      : kind === "image"
      ? "Looks like an image — we'll save it to your notes."
      : kind === "text"
      ? aiEnabled
        ? "Looks like text — we'll tidy it into a note."
        : "Looks like text — we'll save it as a note."
      : "Paste a link, some text, or an image.";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <div className="relative w-full max-w-xl bg-card rounded-3xl border border-line shadow-soft-lg p-5 sm:p-6 animate-fade-up">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <SparkIcon className="text-accent" size={18} />
            <h3 className="font-semibold text-ink text-[1.05rem]">Quick capture</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-ink-faint hover:text-ink hover:bg-paper-200 transition-colors"
            title="Close"
          >
            <XIcon size={16} />
          </button>
        </div>
        <p className="text-sm text-ink-soft mb-3.5">Paste anything — a link, some text, or an image.</p>

        {image ? (
          <div className="relative rounded-2xl border border-line bg-paper-100 p-3 flex items-center gap-3">
            <img src={image.dataUrl} alt="Pasted" className="h-16 w-16 object-cover rounded-xl border border-line" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 text-ink text-sm font-medium">
                <ImageIcon size={15} className="text-accent" /> Image ready to save
              </div>
              <p className="text-[0.8rem] text-ink-faint mt-0.5 leading-snug">
                Vision OCR is coming later — for now it's saved with a note stub.
              </p>
            </div>
            <button
              onClick={() => setImage(null)}
              className="p-1.5 rounded-lg text-ink-faint hover:text-ink hover:bg-paper-200 transition-colors shrink-0"
              title="Remove image"
            >
              <XIcon size={15} />
            </button>
          </div>
        ) : (
          <textarea
            ref={areaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
            }}
            rows={5}
            placeholder="Paste a link, type or paste text, or paste an image…"
            className="w-full resize-none bg-paper-100 rounded-2xl border border-line px-3.5 py-3 text-[0.95rem] text-ink placeholder:text-ink-faint outline-none focus:border-accent-soft transition-colors"
          />
        )}

        {/* Capture-type quick-picker — ALWAYS shown for links. When there's no
            AI key the chips stay visible but disabled, with a gentle note, so
            you can see everything the app can do once a key is added. */}
        {kind === "link" && (
          <div className="mt-3.5 animate-fade-in">
            <div className="flex items-center gap-2 mb-1.5 px-0.5">
              <p className="text-[0.8rem] text-ink-faint">What do you want to keep?</p>
              {!aiEnabled && (
                <span className="text-[0.72rem] font-medium text-accent bg-accent-faint border border-accent-soft rounded-full px-2 py-0.5">
                  needs an AI key
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {CAPTURE_TYPES.map((t) => (
                <button
                  key={t.value}
                  onClick={() => aiEnabled && setCaptureType(t.value)}
                  disabled={!aiEnabled}
                  title={aiEnabled ? undefined : "Add a free AI key in Settings to choose what to keep"}
                  className={`px-3 py-1.5 rounded-full text-[0.82rem] font-medium border transition-colors ${
                    !aiEnabled
                      ? "bg-paper-100 text-ink-faint border-line opacity-60 cursor-not-allowed"
                      : captureType === t.value
                      ? "bg-accent text-white border-accent"
                      : "bg-paper-100 text-ink-soft border-line hover:bg-paper-200"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {!aiEnabled && (
              <p className="text-[0.72rem] text-ink-faint mt-1.5 px-0.5 leading-snug">
                Without a key we'll still save the readable page — add a free key in Settings to pick just the summary, key
                ideas, quotes, and more.
              </p>
            )}
          </div>
        )}

        {/* Save-to (destination + project) — shown once there's something to save. */}
        {kind !== "empty" && (
          <div className="mt-3.5 animate-fade-in">
            <p className="text-[0.8rem] text-ink-faint mb-1.5 px-0.5">Save to</p>
            <div className="inline-flex rounded-xl border border-line bg-paper-100 p-0.5 mb-2">
              <button
                onClick={() => setDestination("new")}
                className={`px-3 py-1.5 rounded-lg text-[0.82rem] font-medium transition-colors ${
                  destination === "new" ? "bg-card text-ink shadow-soft" : "text-ink-soft hover:text-ink"
                }`}
              >
                New note
              </button>
              <button
                onClick={() => setDestination("existing")}
                className={`px-3 py-1.5 rounded-lg text-[0.82rem] font-medium transition-colors ${
                  destination === "existing" ? "bg-card text-ink shadow-soft" : "text-ink-soft hover:text-ink"
                }`}
              >
                Add to a note
              </button>
            </div>

            {destination === "new" ? (
              <div className="flex items-center gap-2">
                <FolderIcon size={15} className="text-ink-faint shrink-0" />
                <select
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  className="flex-1 bg-paper-100 rounded-xl border border-line px-3 py-2 text-[0.9rem] text-ink outline-none focus:border-accent-soft transition-colors"
                >
                  <option value="Clippings">Clippings (default capture space)</option>
                  {projects.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.isInbox ? "Inbox (loose notes)" : p.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <NotePicker
                query={noteQuery}
                onQuery={setNoteQuery}
                hits={noteHits}
                picked={pickedNote}
                onPick={(n) => {
                  setPickedNote(n);
                  setNoteQuery(n.title);
                }}
                onClear={() => {
                  setPickedNote(null);
                  setNoteQuery("");
                }}
              />
            )}
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-3">
          <span className="text-[0.8rem] text-ink-faint leading-snug">{hint}</span>
          <div className="flex items-center gap-2 shrink-0">
            {(text || image) && (
              <button
                onClick={reset}
                className="px-3 py-2 rounded-xl text-sm font-semibold text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
              >
                Clear
              </button>
            )}
            <Button
              onClick={submit}
              disabled={busy || kind === "empty" || (destination === "existing" && !pickedNote)}
            >
              {busy ? <Spinner size={16} /> : kind === "link" ? <LinkIcon size={16} /> : <PlusIcon size={16} />}
              {busy ? "Saving…" : destination === "existing" ? "Add to note" : "Capture"}
            </Button>
          </div>
        </div>
        <p className="mt-2.5 text-[0.72rem] text-ink-faint leading-snug">
          Paste-based, on purpose — a local app can't watch your system clipboard, so you're always in control.
          <span className="hidden sm:inline"> Tip: ⌘⏎ to capture.</span>
        </p>
      </div>

      {linkModal && (
        <SuggestedLinks
          noteId={linkModal.noteId}
          noteTitle={linkModal.title}
          links={linkModal.links}
          onClose={() => {
            const id = linkModal.noteId;
            setLinkModal(null);
            onClose();
            nav(`/note/${encodeURIComponent(id)}`);
          }}
          onApplied={() => onSaved?.()}
        />
      )}
    </div>
  );
}

/** Map a project label to a vault folder for createNote ("Inbox" → root). */
function folderForProject(project: string): string {
  return project === "Inbox" ? "" : project;
}

/** A compact searchable note picker for "add to an existing note". Types into a
 *  search box; a result list drops below. Picking one fills the box + a check. */
function NotePicker({
  query,
  onQuery,
  hits,
  picked,
  onPick,
  onClear,
}: {
  query: string;
  onQuery: (q: string) => void;
  hits: { id: string; title: string }[];
  picked: PickedNote;
  onPick: (n: { id: string; title: string }) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <div className="flex items-center gap-2 bg-paper-100 rounded-xl border border-line px-3 py-2 focus-within:border-accent-soft transition-colors">
        {picked ? (
          <CheckIcon size={15} className="text-[#2f6b45] shrink-0" />
        ) : (
          <SearchIcon size={15} className="text-ink-faint shrink-0" />
        )}
        <input
          value={query}
          onChange={(e) => {
            onQuery(e.target.value);
            if (picked) onClear();
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Search your notes…"
          className="flex-1 bg-transparent text-[0.9rem] text-ink placeholder:text-ink-faint outline-none"
        />
        {picked && (
          <button
            onClick={onClear}
            className="p-0.5 rounded text-ink-faint hover:text-ink shrink-0"
            title="Choose a different note"
          >
            <XIcon size={14} />
          </button>
        )}
      </div>
      {open && !picked && hits.length > 0 && (
        <div className="absolute z-40 mt-1 w-full bg-card rounded-xl border border-line shadow-soft-lg overflow-hidden max-h-56 overflow-y-auto py-1">
          {hits.map((h) => (
            <button
              key={h.id}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(h);
                setOpen(false);
              }}
              className="w-full text-left px-3.5 py-2 text-sm text-ink hover:bg-paper-200 truncate transition-colors"
            >
              {h.title}
            </button>
          ))}
        </div>
      )}
      {open && !picked && query.trim() && hits.length === 0 && (
        <div className="absolute z-40 mt-1 w-full bg-card rounded-xl border border-line shadow-soft-lg px-3.5 py-3 text-sm text-ink-faint">
          No matching notes.
        </div>
      )}
    </div>
  );
}

/** First non-empty line, trimmed to a sensible note title. */
function deriveTitle(body: string): string {
  const first = body.split("\n").map((l) => l.trim()).find(Boolean) || "Quick note";
  const clean = first.replace(/^#+\s*/, "").replace(/[*_`>#-]/g, "").trim();
  return clean.length > 60 ? clean.slice(0, 57).trimEnd() + "…" : clean || "Quick note";
}
