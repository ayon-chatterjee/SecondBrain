import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Card, Button, NoteTypeIcon } from "../components/ui";
import { AskIcon, SparkIcon, SettingsIcon } from "../components/Icons";
import { renderMarkdown } from "../lib/markdown";

interface Source {
  n: number;
  id: string;
  title: string;
  type?: string;
}
interface Turn {
  q: string;
  answer: string;
  sources: Source[];
  notice?: string;
  error?: string;
  done: boolean;
  via?: string; // provider label that answered, for the subtle "via X" badge
}

const SUGGESTIONS = [
  "What have I saved about note-taking?",
  "Summarize my most recent notes",
  "What connects my ideas together?",
];

export default function AskPage() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<EventSource | null>(null);
  const startedRef = useRef(false);

  const ask = (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setInput("");
    setBusy(true);
    const turn: Turn = { q, answer: "", sources: [], done: false };
    setTurns((t) => [...t, turn]);

    esRef.current?.close();
    const es = new EventSource(`/api/ask?q=${encodeURIComponent(q)}`);
    esRef.current = es;

    const update = (patch: Partial<Turn>) =>
      setTurns((all) => {
        const copy = all.slice();
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = { ...last, ...patch, answer: patch.answer ?? last.answer };
        return copy;
      });

    es.addEventListener("sources", (e: MessageEvent) => {
      const d = JSON.parse(e.data);
      update({ sources: d.sources });
    });
    es.addEventListener("via", (e: MessageEvent) => {
      try {
        const d = JSON.parse(e.data);
        update({ via: d.label });
      } catch {
        /* ignore */
      }
    });
    es.addEventListener("token", (e: MessageEvent) => {
      const d = JSON.parse(e.data);
      setTurns((all) => {
        const copy = all.slice();
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = { ...last, answer: last.answer + d.text };
        return copy;
      });
    });
    es.addEventListener("notice", (e: MessageEvent) => {
      const d = JSON.parse(e.data);
      update({ notice: d.message, done: true });
      es.close();
      setBusy(false);
    });
    es.addEventListener("error", (e: MessageEvent) => {
      let msg = "The connection dropped. Please try again.";
      try {
        if ((e as MessageEvent).data) msg = JSON.parse((e as MessageEvent).data).message;
      } catch {
        /* network-level error */
      }
      update({ error: msg, done: true });
      es.close();
      setBusy(false);
    });
    es.addEventListener("done", () => {
      update({ done: true });
      es.close();
      setBusy(false);
    });
    es.onerror = () => {
      update({ done: true });
      es.close();
      setBusy(false);
    };
  };

  // Deep-link from Home ?q=
  useEffect(() => {
    const q = params.get("q");
    if (q && !startedRef.current) {
      startedRef.current = true;
      ask(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [turns]);

  useEffect(() => () => esRef.current?.close(), []);

  const empty = turns.length === 0;

  return (
    <div className="flex flex-col h-full max-w-3xl mx-auto w-full">
      {/* Scrollable conversation */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-8 pt-10 pb-6">
        {empty ? (
          <div className="text-center pt-10 animate-fade-up">
            <div className="mx-auto w-16 h-16 rounded-2xl bg-accent-faint flex items-center justify-center mb-5">
              <AskIcon className="text-accent" size={30} />
            </div>
            <h1 className="font-serif text-[2rem] font-semibold text-ink tracking-tight mb-2">
              Ask your brain
            </h1>
            <p className="text-ink-soft max-w-md mx-auto mb-8">
              Ask anything about the notes you've saved. Answers come with links to the exact notes
              they came from, so you can always check the source.
            </p>
            <div className="flex flex-col items-stretch gap-2.5 max-w-md mx-auto">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => ask(s)}
                  className="text-left px-4 py-3 rounded-xl bg-card border border-line shadow-card text-ink hover:border-accent-soft hover:shadow-soft transition-all text-[0.95rem] flex items-center gap-3"
                >
                  <SparkIcon className="text-accent shrink-0" size={16} />
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {turns.map((t, i) => (
              <div key={i} className="animate-fade-up">
                {/* Question */}
                <div className="flex justify-end mb-4">
                  <div className="bg-accent text-white rounded-2xl rounded-br-md px-4 py-2.5 max-w-[85%] text-[0.98rem] font-medium shadow-soft">
                    {t.q}
                  </div>
                </div>

                {/* Answer */}
                <div className="flex gap-3">
                  <div className="w-8 h-8 rounded-xl bg-accent-faint flex items-center justify-center shrink-0 mt-0.5">
                    <SparkIcon className="text-accent" size={16} />
                  </div>
                  <div className="flex-1 min-w-0">
                    {t.notice ? (
                      <Card className="p-4 bg-accent-faint/40 border-accent-soft">
                        <p className="text-[0.92rem] text-ink leading-relaxed">{t.notice}</p>
                        <Button variant="soft" className="mt-3" onClick={() => nav("/settings")}>
                          <SettingsIcon size={15} /> Open Settings
                        </Button>
                      </Card>
                    ) : t.error ? (
                      <Card className="p-4 border-[#e6b8b3] bg-[#faeeec]">
                        <p className="text-[0.92rem] text-[#8a352f]">{t.error}</p>
                      </Card>
                    ) : (
                      <>
                        <div
                          className="prose-note text-[1.02rem]"
                          dangerouslySetInnerHTML={{ __html: renderMarkdown(t.answer || (t.done ? "" : "…"), new Set()) }}
                        />
                        {!t.done && t.answer && <span className="inline-block w-2 h-4 bg-accent/60 animate-pulse-soft ml-0.5 align-middle" />}
                        {/* Quiet "via <provider>" badge — shows which provider answered. */}
                        {t.done && t.via && t.answer && (
                          <div className="mt-2 text-[0.72rem] text-ink-faint inline-flex items-center gap-1">
                            <SparkIcon size={11} className="text-accent/70" /> via {t.via}
                          </div>
                        )}
                        {/* Source chips */}
                        {t.sources.length > 0 && (
                          <div className="mt-4 flex flex-wrap gap-2">
                            {dedupe(t.sources).map((s) => (
                              <button
                                key={s.id}
                                onClick={() => nav(`/note/${encodeURIComponent(s.id)}`)}
                                className="inline-flex items-center gap-1.5 text-[0.8rem] font-medium text-ink bg-card border border-line rounded-lg px-2.5 py-1.5 hover:border-accent-soft hover:text-accent transition-all shadow-card"
                              >
                                <NoteTypeIcon type={(s.type as any) || "note"} className="text-ink-faint" />
                                {s.title}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="px-8 pb-6 pt-2">
        <div className="flex items-center gap-3 bg-card rounded-2xl border border-line shadow-soft px-4 py-3 focus-within:shadow-soft-lg focus-within:border-accent-soft transition-all">
          <AskIcon className="text-ink-faint shrink-0" size={20} />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && ask(input)}
            placeholder="Ask a question about your notes…"
            className="flex-1 bg-transparent outline-none text-[1.02rem] text-ink placeholder:text-ink-faint"
          />
          <Button onClick={() => ask(input)} disabled={busy || !input.trim()}>
            Ask
          </Button>
        </div>
      </div>
    </div>
  );
}

function dedupe(sources: Source[]): Source[] {
  const seen = new Set<string>();
  const out: Source[] = [];
  for (const s of sources) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out;
}
