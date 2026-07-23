import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { LinkIcon, SparkIcon, XIcon, PlayIcon } from "./Icons";
import { Spinner, useToast } from "./ui";

/**
 * "Insert from link" — a small toolbar popover that reads a web / YouTube link
 * into clean markdown and hands it back via onInsert (which drops it at the
 * cursor or appends it, same as dictation). Nothing is saved as a note.
 *
 * Optional scope narrows the capture: a time range for YouTube (e.g. 2:15–10:30)
 * or a topic/section for a web page (e.g. "the pricing section").
 *
 * Keyless: plain web links still work (Readability needs no AI). YouTube and any
 * scoped request need a key, so we show a gentle hint rather than failing hard.
 */
export function InsertFromLink({
  aiEnabled,
  onInsert,
}: {
  aiEnabled: boolean;
  onInsert: (markdown: string) => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  const looksLikeUrl = (s: string) => /^https?:\/\//i.test(s.trim());
  const looksLikeYouTube = (s: string) =>
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/)/i.test(s);

  // Focus the URL box when the popover opens.
  useEffect(() => {
    if (open) requestAnimationFrame(() => urlRef.current?.focus());
  }, [open]);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    setOpen(false);
    setBusy(false);
  };

  const submit = async () => {
    const link = url.trim();
    if (!looksLikeUrl(link)) {
      toast.push("Paste a full web link starting with http:// or https://", "err");
      return;
    }
    setBusy(true);
    try {
      const r = await api.ingestContent(link, { scope: scope.trim() || undefined });
      if (r.ok && r.markdown && r.markdown.trim()) {
        onInsert(r.markdown.trim());
        if (r.warnings?.length) r.warnings.forEach((w) => toast.push(w, "info"));
        setUrl("");
        setScope("");
        close();
      } else {
        toast.push(r.message || "Couldn't read that link.", r.aiEnabled === false ? "info" : "err");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't reach the reader — is the app running?", "err");
    } finally {
      setBusy(false);
    }
  };

  const isYt = looksLikeYouTube(url);
  const hasScope = scope.trim().length > 0;
  // Keyless: plain web with no scope works; YouTube or any scope needs a key.
  const needsKey = !aiEnabled && (isYt || hasScope);

  return (
    <div className="relative" ref={wrapRef}>
      <button
        onClick={() => setOpen((o) => !o)}
        title="Read a web or YouTube link into this note"
        className={`inline-flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-semibold border transition-all active:scale-[0.98] ${
          open
            ? "text-accent bg-accent-soft border-accent-soft"
            : "text-ink-soft bg-paper-200 border-line hover:text-ink hover:bg-paper-300"
        }`}
      >
        <span className="relative inline-flex">
          <LinkIcon size={15} />
          <SparkIcon size={9} className="absolute -top-1.5 -right-2 text-accent" />
        </span>
        Insert from link
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[22rem] bg-card rounded-2xl border border-line shadow-soft-lg p-4 animate-fade-up">
          <div className="flex items-center justify-between mb-2.5">
            <h4 className="text-sm font-semibold text-ink">Insert from a link</h4>
            <button
              onClick={close}
              className="p-1 rounded-lg text-ink-faint hover:text-ink hover:bg-paper-200 transition-colors"
              title="Close"
            >
              <XIcon size={15} />
            </button>
          </div>
          <p className="text-[0.8rem] text-ink-soft mb-3 leading-snug">
            Pull a web page or YouTube transcript straight into this note.
          </p>

          <div className="flex items-center gap-2.5 bg-paper-100 rounded-xl border border-line px-3 py-2.5 focus-within:border-accent-soft transition-colors">
            {isYt ? (
              <PlayIcon className="text-ink-faint shrink-0" size={16} />
            ) : (
              <LinkIcon className="text-ink-faint shrink-0" size={16} />
            )}
            <input
              ref={urlRef}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !hasScope && submit()}
              placeholder="Paste a web or YouTube link…"
              className="flex-1 bg-transparent outline-none text-[0.92rem] text-ink placeholder:text-ink-faint min-w-0"
            />
          </div>

          {/* Optional scope — same idea as Home's quick capture. */}
          {looksLikeUrl(url) && (
            <div className="mt-2 flex items-center gap-2.5 bg-paper-100 rounded-xl border border-line px-3 py-2.5 focus-within:border-accent-soft transition-colors">
              <SparkIcon className="text-accent shrink-0" size={15} />
              <input
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submit()}
                placeholder={'Whole thing, or just a part? e.g. 2:15–10:30 or "the pricing section"'}
                className="flex-1 bg-transparent outline-none text-[0.9rem] text-ink placeholder:text-ink-faint min-w-0"
              />
            </div>
          )}

          {needsKey && (
            <p className="mt-2.5 text-[0.78rem] text-ink-faint leading-snug">
              {isYt
                ? "Reading YouTube needs a free AI key (add one in Settings). Plain web links work without it."
                : "Picking out a part needs a free AI key (add one in Settings). Without it, the whole page is saved."}
            </p>
          )}

          <div className="mt-3.5 flex justify-end gap-2">
            <button
              onClick={close}
              className="px-3.5 py-2 rounded-xl text-sm font-semibold text-ink-soft hover:text-ink hover:bg-paper-200 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={busy || !looksLikeUrl(url)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold text-white bg-accent hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {busy ? <Spinner size={15} /> : <LinkIcon size={15} />}
              {busy ? "Reading…" : "Insert"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
