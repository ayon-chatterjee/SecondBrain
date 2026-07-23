import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type AnalysisKind } from "../lib/api";
import { renderMarkdown } from "../lib/markdown";
import { Button, Spinner } from "./ui";
import { XIcon, SparkIcon, HistoryIcon, LinkIcon } from "./Icons";
import { LinkPicker } from "./LinkPicker";

// One of the per-note actions. "flashcards" is generation; the rest are analyze().
export type IntelKind = AnalysisKind | "flashcards";

const TITLES: Record<IntelKind, string> = {
  flashcards: "Flashcards",
  gaps: "Knowledge gaps",
  contradictions: "Contradictions",
  compare: "Compare notes",
  "learning-path": "Learning path",
};

const BLURBS: Record<IntelKind, string> = {
  flashcards: "Turning the key ideas in this note into study cards.",
  gaps: "Looking at what this note covers — and what it doesn't yet.",
  contradictions: "Checking whether your notes on this disagree anywhere.",
  compare: "Laying two notes side by side.",
  "learning-path": "Ordering your notes into a path toward this goal.",
};

interface FlashResult {
  added: number;
  duplicates: number;
  total: number;
}

/**
 * Right-side slide-over for per-note intelligence actions. Fires the correct
 * request on open, renders the structured result as markdown, and degrades to a
 * friendly "needs an AI key" panel when keyless / quota-paused.
 */
export function IntelDrawer({
  kind,
  noteId,
  noteTitle,
  onClose,
}: {
  kind: IntelKind;
  noteId: string;
  noteTitle: string;
  onClose: () => void;
}) {
  const nav = useNavigate();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState<string | null>(null);
  const [flash, setFlash] = useState<FlashResult | null>(null);
  const [via, setVia] = useState<string | undefined>();
  const [contextNotes, setContextNotes] = useState<{ id: string; title: string }[]>([]);
  // compare needs a second note first.
  const [compareWith, setCompareWith] = useState<{ id: string; title: string } | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(kind === "compare");
  // learning-path needs a goal string first (default seeded from the note title).
  const [goal, setGoal] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState(kind === "learning-path" ? noteTitle : "");
  const titlesRef = useRef<Map<string, string>>(new Map());

  const reset = () => {
    setNotice(null);
    setError(null);
    setMarkdown(null);
    setFlash(null);
    setVia(undefined);
    setContextNotes([]);
  };

  const run = useCallback(
    async (secondNoteId?: string, goalOverride?: string) => {
      reset();
      setLoading(true);
      try {
        if (kind === "flashcards") {
          const r = await api.makeFlashcards({ noteId });
          if (r.ok) {
            setFlash({
              added: r.added ?? 0,
              duplicates: r.duplicates ?? 0,
              total: r.cards?.length ?? 0,
            });
            setVia(r.via);
          } else {
            setNotice(r.notice || r.error || "Add a free AI key in Settings to make flashcards.");
          }
          return;
        }
        const target: string | string[] =
          kind === "compare"
            ? [noteId, secondNoteId || compareWith?.id || ""]
            : kind === "learning-path"
            ? goalOverride || goal || noteTitle
            : noteId;
        const r = await api.analyze(kind, target);
        if (r.ok && r.data) {
          setContextNotes(r.contextNotes || []);
          setVia(r.via);
          setMarkdown(renderResult(kind, r.data));
        } else {
          setNotice(r.notice || r.error || "Add a free AI key in Settings to run this.");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong.");
      } finally {
        setLoading(false);
      }
    },
    [kind, noteId, noteTitle, compareWith, goal]
  );

  // Auto-run on open, except compare (needs a second note) and learning-path
  // (needs a goal) — both prompt the user first.
  useEffect(() => {
    if (kind !== "compare" && kind !== "learning-path") void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, noteId]);

  // Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const onPickCompare = (title: string) => {
    // LinkPicker returns a title; resolve to an id via link-suggest lookup.
    api
      .linkSuggest(title)
      .then((r) => {
        const match = r.suggestions.find((s) => s.title === title) || r.suggestions[0];
        if (match && match.id !== noteId) {
          setCompareWith({ id: match.id, title: match.title });
          setPickerOpen(false);
          void run(match.id);
        }
      })
      .catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-[70] flex justify-end" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" onClick={onClose} />
      <aside className="relative w-full max-w-md h-full bg-card border-l border-line shadow-soft-lg flex flex-col animate-slide-in-right">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-line shrink-0">
          <div className="flex items-start gap-2.5">
            <span className="h-8 w-8 rounded-lg bg-accent-faint flex items-center justify-center shrink-0 mt-0.5">
              <SparkIcon className="text-accent" size={17} />
            </span>
            <div>
              <h2 className="font-serif text-[1.2rem] font-semibold text-ink leading-tight">
                {TITLES[kind]}
              </h2>
              <p className="text-[0.78rem] text-ink-faint truncate max-w-[16rem]">{noteTitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-2 -mr-1 rounded-lg text-ink-faint hover:text-ink hover:bg-paper-200 transition-colors"
          >
            <XIcon size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5">
          {/* Compare: pick a second note first */}
          {kind === "compare" && !compareWith && !loading && (
            <div>
              <p className="text-sm text-ink-soft mb-3">
                Compare “{noteTitle}” with another note:
              </p>
              {pickerOpen ? (
                <LinkPicker
                  query={pickerQuery}
                  onQueryChange={setPickerQuery}
                  onPick={onPickCompare}
                  onClose={() => setPickerOpen(false)}
                  anchor="modal"
                />
              ) : (
                <Button variant="soft" onClick={() => setPickerOpen(true)}>
                  <LinkIcon size={15} /> Choose a note
                </Button>
              )}
            </div>
          )}

          {/* Learning path: ask for a goal first */}
          {kind === "learning-path" && !goal && !loading && (
            <div>
              <p className="text-sm text-ink-soft mb-3">
                What do you want to learn or get better at? We'll order your notes into a path
                toward it.
              </p>
              <textarea
                value={goalDraft}
                onChange={(e) => setGoalDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" && (e.metaKey || e.ctrlKey)) && goalDraft.trim()) {
                    e.preventDefault();
                    const g = goalDraft.trim();
                    setGoal(g);
                    void run(undefined, g);
                  }
                }}
                rows={3}
                autoFocus
                placeholder="e.g. Understand how our pricing model works end to end"
                className="w-full rounded-xl border border-line bg-paper-100 px-3.5 py-2.5 text-[0.95rem] text-ink placeholder:text-ink-faint focus:outline-none focus:border-accent-soft focus:ring-2 focus:ring-accent-faint resize-none"
              />
              <Button
                className="mt-3"
                disabled={!goalDraft.trim()}
                onClick={() => {
                  const g = goalDraft.trim();
                  if (!g) return;
                  setGoal(g);
                  void run(undefined, g);
                }}
              >
                <SparkIcon size={15} /> Build the path
              </Button>
            </div>
          )}

          {loading && (
            <div className="flex items-center gap-2.5 text-ink-soft text-sm py-6">
              <Spinner size={16} /> {BLURBS[kind]}
            </div>
          )}

          {error && !loading && (
            <div className="text-sm text-[#a5352f] bg-[#f6e3e0] rounded-xl px-4 py-3">{error}</div>
          )}

          {/* Keyless / quota-paused — friendly, never a dead end */}
          {notice && !loading && (
            <div className="rounded-xl border border-line bg-paper-100 px-4 py-4">
              <p className="text-sm text-ink-soft leading-relaxed">{notice}</p>
              <Button variant="soft" className="mt-3" onClick={() => nav("/settings")}>
                Open Settings
              </Button>
            </div>
          )}

          {/* Flashcards result */}
          {flash && !loading && (
            <div>
              <div className="rounded-xl bg-accent-faint border border-accent-soft px-4 py-4 mb-4">
                <p className="font-serif text-[1.1rem] font-semibold text-ink">
                  {flash.added > 0
                    ? `${flash.added} new card${flash.added === 1 ? "" : "s"} added`
                    : "No new cards this time"}
                </p>
                <p className="text-[0.85rem] text-ink-soft mt-1">
                  {flash.added > 0
                    ? `This note now has ${flash.total} card${flash.total === 1 ? "" : "s"} to study.`
                    : flash.total > 0
                    ? `You already have ${flash.total} card${flash.total === 1 ? "" : "s"} for this note.`
                    : "The note may be too short to draw questions from."}
                  {flash.duplicates > 0 && ` (${flash.duplicates} were already in your deck.)`}
                </p>
              </div>
              {flash.total > 0 && (
                <Button onClick={() => nav(`/study?noteId=${encodeURIComponent(noteId)}`)}>
                  <HistoryIcon size={16} /> Study now
                </Button>
              )}
            </div>
          )}

          {/* Analysis result (markdown-rendered) */}
          {markdown && !loading && (
            <div>
              <div
                className="prose-note text-[0.95rem]"
                dangerouslySetInnerHTML={{ __html: markdown }}
              />
              {contextNotes.length > 0 && (
                <div className="mt-6 pt-4 border-t border-line">
                  <p className="text-[0.72rem] font-semibold text-ink-faint uppercase tracking-wide mb-2">
                    Based on these notes
                  </p>
                  <div className="space-y-1.5">
                    {contextNotes.map((n) => (
                      <button
                        key={n.id}
                        onClick={() => nav(`/note/${encodeURIComponent(n.id)}`)}
                        className="w-full text-left text-[0.85rem] text-accent hover:text-accent-hover truncate"
                      >
                        {n.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {via && !loading && (
          <div className="px-5 py-2.5 border-t border-line text-[0.72rem] text-ink-faint shrink-0">
            Generated via {via}
          </div>
        )}
      </aside>
    </div>
  );
}

// Convert each analysis kind's structured JSON into readable markdown, which we
// then render with the app's own renderMarkdown for consistent styling.
function renderResult(kind: AnalysisKind, data: any): string {
  if (data?.empty) {
    return String(data.summary || "No related notes were found to analyze.");
  }
  const lines: string[] = [];
  if (data?.summary) lines.push(`${data.summary}\n`);

  if (kind === "gaps") {
    const gaps = Array.isArray(data.gaps) ? data.gaps : [];
    if (gaps.length) {
      lines.push("## What's missing\n");
      for (const g of gaps) {
        lines.push(`- **${g.gap}**${g.why ? ` — ${g.why}` : ""}`);
      }
      lines.push("");
    }
    const sugg = Array.isArray(data.suggestions) ? data.suggestions : [];
    if (sugg.length) {
      lines.push("## Where to go next\n");
      for (const s of sugg) lines.push(`- ${s}`);
    }
  } else if (kind === "contradictions") {
    const cs = Array.isArray(data.contradictions) ? data.contradictions : [];
    if (!cs.length) {
      lines.push("_No clear contradictions found — your notes on this hold together._");
    } else {
      lines.push("## Where your notes disagree\n");
      for (const c of cs) {
        lines.push(`- **${c.claimA}** vs **${c.claimB}**`);
        if (c.note) lines.push(`  - ${c.note}`);
      }
    }
  } else if (kind === "compare") {
    const dims = Array.isArray(data.dimensions) ? data.dimensions : [];
    for (const d of dims) {
      lines.push(`### ${d.dimension}`);
      for (const it of d.items || []) {
        lines.push(`- **${it.subject}:** ${it.value}`);
      }
      lines.push("");
    }
    const sims = Array.isArray(data.similarities) ? data.similarities : [];
    if (sims.length) {
      lines.push("## In common\n");
      for (const s of sims) lines.push(`- ${s}`);
      lines.push("");
    }
    const diffs = Array.isArray(data.differences) ? data.differences : [];
    if (diffs.length) {
      lines.push("## Differences\n");
      for (const d of diffs) lines.push(`- ${d}`);
    }
  } else if (kind === "learning-path") {
    if (data.goal) lines.push(`**Goal:** ${data.goal}\n`);
    const steps = Array.isArray(data.steps) ? data.steps : [];
    if (steps.length) {
      lines.push("## Your path\n");
      steps.forEach((s: any, i: number) => {
        lines.push(`${i + 1}. ${s.step}${s.external ? " _(external)_" : ""}`);
      });
      lines.push("");
    }
    const gaps = Array.isArray(data.externalGaps) ? data.externalGaps : [];
    if (gaps.length) {
      lines.push("## Worth seeking out\n");
      for (const g of gaps) lines.push(`- ${g}`);
    }
  }

  const out = lines.join("\n").trim();
  return renderMarkdown(out || "_No structured result was returned._", new Set());
}
