import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { CalendarIcon, SparkIcon, XIcon } from "./Icons";

/**
 * Subtle header nudge for the *today* daily note: surfaces an On-This-Day memory
 * and one "revisit this" idea, each linking to the note. Rendered in the UI only
 * — it never touches the note file. Dismissible for the session.
 */
export function TodayNudge() {
  const nav = useNavigate();
  const [memory, setMemory] = useState<{ id: string; title: string; ago: string } | null>(null);
  const [revisit, setRevisit] = useState<{ id: string; title: string; why: string } | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .onThisDay()
      .then((r) => {
        if (!alive) return;
        const first = r.groups[0]?.notes[0];
        if (first) setMemory({ id: first.id, title: first.title, ago: first.ago });
      })
      .catch(() => {});
    api
      .resurface({ limit: 1 })
      .then((r) => {
        if (!alive) return;
        const n = r.notes[0];
        if (n) setRevisit({ id: n.id, title: n.title, why: n.why });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (dismissed || (!memory && !revisit)) return null;

  const open = (id: string) => nav(`/note/${encodeURIComponent(id)}`);

  return (
    <div className="mb-4 rounded-2xl border border-accent-soft/60 bg-accent-faint/50 px-4 py-3 animate-fade-in">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-1.5">
          {memory && (
            <button
              onClick={() => open(memory.id)}
              className="group flex items-center gap-2 text-left w-full"
            >
              <CalendarIcon size={15} className="text-accent shrink-0" />
              <span className="text-[0.86rem] text-ink-soft truncate">
                <span className="font-medium">{memory.ago}:</span>{" "}
                <span className="text-ink group-hover:text-accent transition-colors">
                  {memory.title}
                </span>
              </span>
            </button>
          )}
          {revisit && (
            <button
              onClick={() => open(revisit.id)}
              className="group flex items-center gap-2 text-left w-full"
            >
              <SparkIcon size={15} className="text-accent shrink-0" />
              <span className="text-[0.86rem] text-ink-soft truncate">
                <span className="font-medium">Revisit:</span>{" "}
                <span className="text-ink group-hover:text-accent transition-colors">
                  {revisit.title}
                </span>
              </span>
            </button>
          )}
        </div>
        <button
          onClick={() => setDismissed(true)}
          aria-label="Dismiss"
          className="shrink-0 p-1 -mr-1 -mt-0.5 rounded-lg text-ink-faint hover:text-ink hover:bg-paper-200 transition-colors"
        >
          <XIcon size={15} />
        </button>
      </div>
    </div>
  );
}
